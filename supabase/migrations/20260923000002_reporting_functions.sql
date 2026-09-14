-- The reporting functions: recording, rolling up, reconciling, pruning.
--
-- Three properties matter more than anything else here.
--
-- Idempotent. `rebuild_report_daily` can be run over any range any number of
-- times and produces the same rows, because every write is an upsert of a value
-- recomputed from source. That is what makes the projections rebuildable rather
-- than merely derived, and it is why an operator can re-run a day without
-- worrying about doubling it.
--
-- Unforgeable. `record_storefront_events` is reachable from an unauthenticated
-- endpoint, so it resolves the store from the Host it was called with and
-- ignores anything else in the request. A store id supplied by the caller would
-- let anyone write traffic into anyone else's analytics. It is also where the
-- request's own fields are turned into the stored columns, so a browser cannot
-- claim to be a different device or country than it is.
--
-- Bounded. Every free-text value is length-checked by the table, and the day
-- bucket is UTC, so `reporting_day` is the single definition of "which day is
-- this" for the whole pipeline.

-- ---------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------

/**
 * The UTC day a moment belongs to.
 *
 * UTC rather than the server's timezone: a day bucket that moved with the
 * deployment's locale would make two rollups of the same data disagree, and a
 * store's "today" would change depending on where it was rendered.
 */
create or replace function public.reporting_day(moment timestamptz)
returns date
language sql
immutable
set search_path = ''
as $$
  select (moment at time zone 'UTC')::date;
$$;

/**
 * A timestamp from untrusted text, or a fallback.
 *
 * The cast is inside the function so its exception is caught here. A bad value
 * from the collector would otherwise abort the whole insert and lose the batch,
 * which is the wrong outcome for one malformed event among twenty good ones.
 */
create or replace function public.reporting_safe_timestamptz(
  raw text,
  fallback timestamptz
)
returns timestamptz
language plpgsql
immutable
set search_path = ''
as $$
begin
  if raw is null or length(btrim(raw)) = 0 then
    return fallback;
  end if;

  return raw::timestamptz;
exception
  when others then
    return fallback;
end;
$$;

/**
 * Which kind of referrer a host is.
 *
 * Derived in the database rather than accepted from the browser: the referrer
 * is the one signal a spammer would most like to choose, and a stored category
 * that disagrees with the raw host is worse than no category at all.
 */
create or replace function public.reporting_referrer_category(referrer_host text)
returns public.referrer_category
language sql
immutable
set search_path = ''
as $$
  select case
    when referrer_host is null or length(btrim(referrer_host)) = 0
      then 'DIRECT'::public.referrer_category
    -- Ads are checked before search: `googleadservices.com` is a search
    -- company's ad host, and calling it SEARCH would flatter a paid campaign.
    when referrer_host ~* '(^|\.)(doubleclick|googleadservices|adservice|ads?)\.'
      then 'ADS'::public.referrer_category
    when referrer_host ~* '(^|\.)(google|bing|duckduckgo|yahoo|yandex|baidu|ecosia|brave|startpage)\.'
      then 'SEARCH'::public.referrer_category
    -- Short hosts are anchored: an unanchored `x\.` would read `box.com` as
    -- social, and `t\.` would catch half the internet.
    when referrer_host ~* '(^|\.)(facebook|instagram|twitter|linkedin|tiktok|pinterest|reddit|youtube|threads|mastodon)\.'
      then 'SOCIAL'::public.referrer_category
    when referrer_host ~* '(^|\.)(x\.com|t\.co|lnkd\.in|fb\.me|ig\.me)$'
      then 'SOCIAL'::public.referrer_category
    when referrer_host ~* '(^|\.)(mail|email|newsletter|substack)\.'
      then 'EMAIL'::public.referrer_category
    else 'OTHER'::public.referrer_category
  end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Recording storefront events
-- ---------------------------------------------------------------------------

/**
 * Stores one bounded batch of storefront events.
 *
 * Returns the number of rows accepted, which is not the number sent: a retried
 * beacon, an event for a store that is not published, and an event from a
 * visitor who has not granted consent all end up as nothing, and none of them
 * is an error worth failing a request over. Analytics must never be a reason a
 * storefront breaks (requirement 18.4).
 */
create or replace function public.record_storefront_events(
  target_hostname text,
  events jsonb,
  event_context jsonb
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved record;
  consent_mode public.analytics_consent_mode;
  accepted integer;
begin
  if target_hostname is null or length(btrim(target_hostname)) = 0 then
    raise exception 'A hostname is required' using errcode = '22023';
  end if;

  if events is null or jsonb_typeof(events) <> 'array' then
    raise exception 'Events must be an array' using errcode = '22023';
  end if;

  -- Bounded so one caller cannot fill the table in a single request.
  if jsonb_array_length(events) > 25 then
    raise exception 'At most 25 events per request' using errcode = '22023';
  end if;

  -- The store is decided by the hostname the request arrived on - a storefront
  -- host resolves to its own store, and an app host resolves to nothing.
  select r.store_id, r.workspace_id into resolved
  from public.resolve_storefront(target_hostname) r
  limit 1;

  if resolved.store_id is null then
    return 0;
  end if;

  select ss.analytics_consent_mode into consent_mode
  from public.store_settings ss
  where ss.store_id = resolved.store_id;

  consent_mode := coalesce(consent_mode, 'OPTIONAL');

  insert into public.storefront_events (
    workspace_id,
    store_id,
    event_name,
    occurred_at,
    dedup_key,
    visitor_key,
    session_key,
    path,
    referrer_host,
    referrer_category,
    device_type,
    country_code,
    consent
  )
  select
    resolved.workspace_id,
    resolved.store_id,
    (e.value ->> 'name')::public.storefront_event_name,
    -- Clamped: a client clock is not evidence. Early values are pulled up to
    -- the retention floor and future ones down to now, so a wrong clock cannot
    -- write an event into a period that has already been reported on.
    greatest(
      least(
        public.reporting_safe_timestamptz(e.value ->> 'occurredAt', now()),
        now() + interval '5 minutes'
      ),
      now() - interval '7 days'
    ),
    e.value ->> 'dedupKey',
    event_context ->> 'visitorKey',
    nullif(left(coalesce(event_context ->> 'sessionKey', ''), 64), ''),
    coalesce(nullif(left(coalesce(e.value ->> 'path', ''), 2048), ''), '/'),
    nullif(left(coalesce(event_context ->> 'referrerHost', ''), 255), ''),
    public.reporting_referrer_category(event_context ->> 'referrerHost'),
    nullif(left(coalesce(event_context ->> 'deviceType', ''), 32), ''),
    nullif(upper(left(coalesce(event_context ->> 'countryCode', ''), 2)), ''),
    coalesce(event_context -> 'consent', '{}'::jsonb)
  from jsonb_array_elements(events) as e
  where
    -- An unknown name is dropped rather than raising: a new event type on the
    -- storefront must not start failing the ones already understood.
    (e.value ->> 'name') in ('PAGE_VIEW', 'VIEW_CONTENT', 'ADD_TO_CART', 'INITIATE_CHECKOUT')
    and length(coalesce(e.value ->> 'dedupKey', '')) between 8 and 128
    and length(coalesce(event_context ->> 'visitorKey', '')) between 8 and 64
    -- Consent is checked here, once, against the store's own setting. With
    -- REQUIRED and no grant the row is never written, which is the point of the
    -- setting and why the check cannot live in the browser.
    and (
      consent_mode = 'OPTIONAL'
      or lower(coalesce(event_context -> 'consent' ->> 'analytics', '')) = 'true'
    )
  on conflict (store_id, dedup_key) do nothing;

  get diagnostics accepted = row_count;

  return accepted;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. The daily rollup
-- ---------------------------------------------------------------------------

/**
 * Rebuilds the daily projections for every day in the range.
 *
 * Traffic and commerce are separate statements, each touching only its own
 * columns. That is deliberate: raw events are pruned after 30 days, and a
 * single upsert of every column would reset an old day's traffic to zero the
 * first time the rollup ran over it after the prune. Written this way, a day
 * whose events are gone keeps the numbers it was last measured with.
 *
 * The window is a parameter rather than "today" so the sweep can rebuild a
 * trailing few days - a refund or a late webhook changes a day that has already
 * been reported on, and the correction has to be able to reach it.
 */
create or replace function public.rebuild_report_daily(
  p_from date,
  p_to date
)
returns table (
  store_days integer,
  workspace_days integer,
  provider_days integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  store_rows integer := 0;
  workspace_rows integer := 0;
  provider_rows integer := 0;
begin
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'A valid date range is required' using errcode = '22023';
  end if;

  -- -------------------------------------------------------------------------
  -- Traffic, per store per day
  -- -------------------------------------------------------------------------
  insert into public.report_store_daily (
    store_id,
    workspace_id,
    day,
    page_views,
    visitors,
    product_views,
    add_to_cart,
    checkout_starts
  )
  select
    e.store_id,
    e.workspace_id,
    public.reporting_day(e.occurred_at) as day,
    count(*) filter (where e.event_name = 'PAGE_VIEW')::integer,
    -- Distinct within the day only: `visitor_key` is rotated daily, so a
    -- 30-day visitor count is the sum of daily uniques, not one person counted
    -- once. Known, deliberate, and the reason the figure is labelled per day.
    count(distinct e.visitor_key)::integer,
    count(*) filter (where e.event_name = 'VIEW_CONTENT')::integer,
    count(*) filter (where e.event_name = 'ADD_TO_CART')::integer,
    count(*) filter (where e.event_name = 'INITIATE_CHECKOUT')::integer
  from public.storefront_events e
  where public.reporting_day(e.occurred_at) between p_from and p_to
  group by e.store_id, e.workspace_id, public.reporting_day(e.occurred_at)
  on conflict (store_id, day) do update set
    page_views = excluded.page_views,
    visitors = excluded.visitors,
    product_views = excluded.product_views,
    add_to_cart = excluded.add_to_cart,
    checkout_starts = excluded.checkout_starts,
    rebuilt_at = now();

  get diagnostics store_rows = row_count;

  -- -------------------------------------------------------------------------
  -- Commerce, per store per day
  -- -------------------------------------------------------------------------
  -- Revenue is summed per currency first and only then collected into one jsonb
  -- map. Aggregating straight into `jsonb_object_agg` over individual orders
  -- would silently collapse every currency to its last order's total, which is
  -- the kind of wrong number nobody catches.
  insert into public.report_store_daily (
    store_id,
    workspace_id,
    day,
    paid_orders,
    refunded_orders,
    revenue_by_currency
  )
  select
    r.store_id,
    r.workspace_id,
    r.day,
    sum(r.paid_count)::integer,
    sum(r.refunded_count)::integer,
    coalesce(
      jsonb_object_agg(r.currency, r.total) filter (where r.total > 0),
      '{}'::jsonb
    )
  from (
    select
      o.store_id,
      o.workspace_id,
      public.reporting_day(o.paid_at) as day,
      o.currency,
      -- A refunded order keeps its paid_at (the constraint on `orders` says so),
      -- so "was it paid" is `paid_at is not null` and "is it still revenue" is
      -- the status. Counting paid orders either way would report money the
      -- merchant gave back.
      coalesce(
        sum(o.total_minor) filter (where o.status <> 'REFUNDED'),
        0
      )::bigint as total,
      count(*) filter (where o.status <> 'REFUNDED')::integer as paid_count,
      count(*) filter (where o.status = 'REFUNDED')::integer as refunded_count
    from public.orders o
    where o.paid_at is not null
      and public.reporting_day(o.paid_at) between p_from and p_to
    group by
      o.store_id,
      o.workspace_id,
      public.reporting_day(o.paid_at),
      o.currency
  ) r
  group by r.store_id, r.workspace_id, r.day
  on conflict (store_id, day) do update set
    paid_orders = excluded.paid_orders,
    refunded_orders = excluded.refunded_orders,
    revenue_by_currency = excluded.revenue_by_currency,
    rebuilt_at = now();

  -- -------------------------------------------------------------------------
  -- The workspace rollup, from the store rows that were just written
  -- -------------------------------------------------------------------------
  -- Rolled up from the store rows rather than from orders and events again, so
  -- the two levels cannot disagree. The cost is that a visitor who browsed two
  -- stores in one workspace is counted twice at the workspace level; the store
  -- figures, which are what a merchant acts on, are exact.
  insert into public.report_workspace_daily (
    workspace_id,
    day,
    page_views,
    visitors,
    product_views,
    add_to_cart,
    checkout_starts,
    paid_orders,
    refunded_orders,
    revenue_by_currency
  )
  select
    d.workspace_id,
    d.day,
    d.page_views,
    d.visitors,
    d.product_views,
    d.add_to_cart,
    d.checkout_starts,
    d.paid_orders,
    d.refunded_orders,
    coalesce(revenue.revenue_by_currency, '{}'::jsonb)
  from (
    select
      s.workspace_id,
      s.day,
      sum(s.page_views)::integer as page_views,
      sum(s.visitors)::integer as visitors,
      sum(s.product_views)::integer as product_views,
      sum(s.add_to_cart)::integer as add_to_cart,
      sum(s.checkout_starts)::integer as checkout_starts,
      sum(s.paid_orders)::integer as paid_orders,
      sum(s.refunded_orders)::integer as refunded_orders
    from public.report_store_daily s
    where s.day between p_from and p_to
    group by s.workspace_id, s.day
  ) d
  left join (
    select
      s.workspace_id,
      s.day,
      jsonb_object_agg(entry.key, entry.total) as revenue_by_currency
    from (
      select
        s.workspace_id,
        s.day,
        s.revenue_by_currency,
        s.store_id
      from public.report_store_daily s
      where s.day between p_from and p_to
    ) s
    cross join lateral (
      select key, sum(value::bigint) as total
      from jsonb_each_text(s.revenue_by_currency)
      group by key
    ) entry
    group by s.workspace_id, s.day, s.store_id
  ) revenue
    on revenue.workspace_id = d.workspace_id and revenue.day = d.day
  on conflict (workspace_id, day) do update set
    page_views = excluded.page_views,
    visitors = excluded.visitors,
    product_views = excluded.product_views,
    add_to_cart = excluded.add_to_cart,
    checkout_starts = excluded.checkout_starts,
    paid_orders = excluded.paid_orders,
    refunded_orders = excluded.refunded_orders,
    revenue_by_currency = excluded.revenue_by_currency,
    rebuilt_at = now();

  get diagnostics workspace_rows = row_count;

  -- -------------------------------------------------------------------------
  -- Payment providers, platform-wide
  -- -------------------------------------------------------------------------
  insert into public.report_payment_provider_daily (
    provider_key,
    day,
    attempts,
    succeeded,
    failed,
    expired,
    amount_by_currency
  )
  select
    d.provider_key,
    d.day,
    d.attempts,
    d.succeeded,
    d.failed,
    d.expired,
    coalesce(a.amount_by_currency, '{}'::jsonb)
  from (
    select
      t.provider_key,
      t.day,
      sum(t.attempt_count)::integer as attempts,
      coalesce(sum(t.attempt_count) filter (where t.status = 'SUCCEEDED'), 0)::integer as succeeded,
      coalesce(sum(t.attempt_count) filter (where t.status = 'FAILED'), 0)::integer as failed,
      coalesce(
        sum(t.attempt_count) filter (where t.status in ('CANCELLED', 'EXPIRED')),
        0
      )::integer as expired
    from (
      select
        a.provider_key,
        public.reporting_day(a.created_at) as day,
        a.status,
        a.currency,
        count(*)::integer as attempt_count,
        sum(a.amount_minor)::bigint as amount
      from public.payment_attempts a
      where public.reporting_day(a.created_at) between p_from and p_to
      group by
        a.provider_key,
        public.reporting_day(a.created_at),
        a.status,
        a.currency
    ) t
    group by t.provider_key, t.day
  ) d
  left join (
    select
      a.provider_key,
      public.reporting_day(a.created_at) as day,
      jsonb_object_agg(a.currency, a.amount) as amount_by_currency
    from (
      select
        a.provider_key,
        a.created_at,
        a.currency,
        sum(a.amount_minor)::bigint as amount
      from public.payment_attempts a
      where a.status = 'SUCCEEDED'
        and public.reporting_day(a.created_at) between p_from and p_to
      group by a.provider_key, a.created_at, a.currency
    ) a
    group by a.provider_key, public.reporting_day(a.created_at)
  ) a
    on a.provider_key = d.provider_key and a.day = d.day
  on conflict (provider_key, day) do update set
    attempts = excluded.attempts,
    succeeded = excluded.succeeded,
    failed = excluded.failed,
    expired = excluded.expired,
    amount_by_currency = excluded.amount_by_currency,
    rebuilt_at = now();

  get diagnostics provider_rows = row_count;

  update public.report_checkpoints
  set last_day = p_to,
      last_run_at = now(),
      note = format('Rolled up %s to %s', p_from, p_to),
      updated_at = now()
  where name = 'reporting';

  return query select store_rows, workspace_rows, provider_rows;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Reconciliation
-- ---------------------------------------------------------------------------

/**
 * Finds days where a projection disagrees with its source.
 *
 * Eventual consistency means the projections can be behind, and a bug means
 * they can be wrong. Nothing else would notice the second case: a number that
 * is merely plausible reaches a merchant unchallenged, which is worse than an
 * outage because it is unfalsifiable. This is the job that turns it into a
 * finding.
 *
 * Returns the number of divergent days, and records the outcome so an operator
 * sees when the check last ran, not only when it failed.
 */
create or replace function public.reconcile_reporting(
  p_from date,
  p_to date
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  divergent integer;
begin
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'A valid date range is required' using errcode = '22023';
  end if;

  select count(*)::integer into divergent
  from (
    select s.store_id, s.day
    from public.report_store_daily s
    where s.day between p_from and p_to
      and (
        s.paid_orders <> (
          select count(*)::integer
          from public.orders o
          where o.store_id = s.store_id
            and o.paid_at is not null
            and o.status <> 'REFUNDED'
            and public.reporting_day(o.paid_at) = s.day
        )
        or s.refunded_orders <> (
          select count(*)::integer
          from public.orders o
          where o.store_id = s.store_id
            and o.paid_at is not null
            and o.status = 'REFUNDED'
            and public.reporting_day(o.paid_at) = s.day
        )
        or s.revenue_by_currency <> coalesce((
          select jsonb_object_agg(t.currency, t.total)
          from (
            select o.currency, sum(o.total_minor)::bigint as total
            from public.orders o
            where o.store_id = s.store_id
              and o.paid_at is not null
              and o.status <> 'REFUNDED'
              and public.reporting_day(o.paid_at) = s.day
            group by o.currency
            having sum(o.total_minor) > 0
          ) t
        ), '{}'::jsonb)
        -- Traffic can only be checked while the raw events still exist, so a day
        -- past the retention window is compared on commerce alone rather than
        -- reported as divergent for having been pruned.
        or (
          exists (
            select 1
            from public.storefront_events e
            where e.store_id = s.store_id
              and public.reporting_day(e.occurred_at) = s.day
          )
          and s.page_views <> (
            select count(*)::integer
            from public.storefront_events e
            where e.store_id = s.store_id
              and e.event_name = 'PAGE_VIEW'
              and public.reporting_day(e.occurred_at) = s.day
          )
        )
      )

    union all

    -- A day with orders that never got a projection row at all.
    select o.store_id, public.reporting_day(o.paid_at) as day
    from public.orders o
    where o.paid_at is not null
      and public.reporting_day(o.paid_at) between p_from and p_to
      and not exists (
        select 1
        from public.report_store_daily s
        where s.store_id = o.store_id
          and s.day = public.reporting_day(o.paid_at)
      )
    group by o.store_id, public.reporting_day(o.paid_at)
  ) divergences;

  update public.report_checkpoints
  set note = case
        when divergent = 0 then format('Reconciled %s to %s: no divergence', p_from, p_to)
        else format('Reconciled %s to %s: %s divergent day(s)', p_from, p_to, divergent)
      end,
      last_run_at = now(),
      updated_at = now()
  where name = 'reporting';

  return divergent;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Retention
-- ---------------------------------------------------------------------------

/**
 * Applies the retention policy: 30 days of raw events, 12 months of aggregates.
 *
 * The aggregates outlive the events they were built from on purpose - that is
 * what makes retention a storage decision rather than a reporting one, and why
 * the rollup has to tolerate a day whose events are gone.
 */
create or replace function public.prune_reporting()
returns table (
  events_deleted integer,
  store_days_deleted integer,
  workspace_days_deleted integer,
  provider_days_deleted integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  raw_cutoff timestamptz := now() - interval '30 days';
  aggregate_cutoff date := current_date - interval '12 months';
  deleted_events integer;
  deleted_store_days integer;
  deleted_workspace_days integer;
  deleted_provider_days integer;
begin
  delete from public.storefront_events e where e.occurred_at < raw_cutoff;
  get diagnostics deleted_events = row_count;

  delete from public.report_store_daily s where s.day < aggregate_cutoff;
  get diagnostics deleted_store_days = row_count;

  delete from public.report_workspace_daily s where s.day < aggregate_cutoff;
  get diagnostics deleted_workspace_days = row_count;

  delete from public.report_payment_provider_daily s where s.day < aggregate_cutoff;
  get diagnostics deleted_provider_days = row_count;

  return query
    select deleted_events, deleted_store_days, deleted_workspace_days, deleted_provider_days;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Reads
-- ---------------------------------------------------------------------------

/**
 * How fresh the projections are.
 *
 * Read by the operator report so a stale number is labelled stale. Reporting is
 * eventually consistent by design; the failure this prevents is a merchant or
 * an operator deciding something from a figure whose age nobody mentioned.
 */
create or replace function public.get_reporting_freshness()
returns table (
  name text,
  last_day date,
  last_run_at timestamptz,
  note text
)
language sql
security definer
set search_path = ''
stable
as $$
  select c.name, c.last_day, c.last_run_at, c.note
  from public.report_checkpoints c
  order by c.name;
$$;

/**
 * Where a store's visitors came from, on what, and from where.
 *
 * A function rather than direct table access because `storefront_events` is
 * closed to clients: it holds visitor keys, and a merchant should never receive
 * them, not even scoped to their own store. This aggregates before returning,
 * so nothing identifying leaves the database.
 *
 * Gated on the advanced entitlement (requirements 8.2 and 18.1) and bounded by
 * the 30-day raw retention, which is why the window is clamped here rather than
 * trusted from the caller.
 */
create or replace function public.get_store_traffic(
  target_workspace_id uuid,
  target_store_id uuid,
  p_from date,
  p_to date
)
returns table (
  by_referrer jsonb,
  by_device jsonb,
  by_country jsonb,
  window_from date,
  window_to date
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  effective_from date;
  effective_to date;
begin
  perform public.assert_usage_access(target_workspace_id);

  if not public.is_workspace_member(target_workspace_id) then
    raise exception 'Not a member of this workspace' using errcode = '42501';
  end if;

  if not public.can_use_feature(target_workspace_id, 'analytics.advanced') then
    raise exception 'Advanced analytics is not included in this plan'
      using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.stores s
    where s.id = target_store_id
      and s.workspace_id = target_workspace_id
  ) then
    raise exception 'Unknown store for this workspace' using errcode = '22023';
  end if;

  -- Clamped to what actually exists: raw events are pruned after 30 days, so a
  -- wider request would return a window that looks complete and is not.
  effective_to := least(coalesce(p_to, current_date), current_date);
  effective_from := greatest(coalesce(p_from, effective_to - 29), effective_to - 29);

  return query
  select
    coalesce((
      select jsonb_object_agg(bucket.key, bucket.total)
      from (
        select e.referrer_category::text as key, count(*)::bigint as total
        from public.storefront_events e
        where e.store_id = target_store_id
          and e.event_name = 'PAGE_VIEW'
          and public.reporting_day(e.occurred_at) between effective_from and effective_to
        group by e.referrer_category
      ) bucket
    ), '{}'::jsonb),
    coalesce((
      select jsonb_object_agg(bucket.key, bucket.total)
      from (
        select coalesce(e.device_type, 'UNKNOWN') as key, count(*)::bigint as total
        from public.storefront_events e
        where e.store_id = target_store_id
          and e.event_name = 'PAGE_VIEW'
          and public.reporting_day(e.occurred_at) between effective_from and effective_to
        group by coalesce(e.device_type, 'UNKNOWN')
      ) bucket
    ), '{}'::jsonb),
    coalesce((
      select jsonb_object_agg(bucket.key, bucket.total)
      from (
        select coalesce(e.country_code, 'XX') as key, count(*)::bigint as total
        from public.storefront_events e
        where e.store_id = target_store_id
          and e.event_name = 'PAGE_VIEW'
          and public.reporting_day(e.occurred_at) between effective_from and effective_to
        group by coalesce(e.country_code, 'XX')
      ) bucket
    ), '{}'::jsonb),
    effective_from,
    effective_to;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Privileges
-- ---------------------------------------------------------------------------

revoke execute on function public.reporting_day(timestamptz) from public;
grant execute on function public.reporting_day(timestamptz) to service_role;

revoke execute on function public.reporting_safe_timestamptz(text, timestamptz) from public;
grant execute on function public.reporting_safe_timestamptz(text, timestamptz) to service_role;

revoke execute on function public.reporting_referrer_category(text) from public;
grant execute on function public.reporting_referrer_category(text) to service_role;

-- The collector runs with the service role, so nothing else needs to call this.
revoke execute on function public.record_storefront_events(text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_storefront_events(text, jsonb, jsonb)
  to service_role;

revoke execute on function public.rebuild_report_daily(date, date)
  from public, anon, authenticated;
grant execute on function public.rebuild_report_daily(date, date) to service_role;

revoke execute on function public.reconcile_reporting(date, date)
  from public, anon, authenticated;
grant execute on function public.reconcile_reporting(date, date) to service_role;

revoke execute on function public.prune_reporting()
  from public, anon, authenticated;
grant execute on function public.prune_reporting() to service_role;

revoke execute on function public.get_reporting_freshness()
  from public, anon, authenticated;
grant execute on function public.get_reporting_freshness() to service_role;

-- The one merchant-facing read. The function checks membership and the
-- entitlement itself, so it is safe to expose to an authenticated session.
revoke execute on function public.get_store_traffic(uuid, uuid, date, date)
  from public, anon;
grant execute on function public.get_store_traffic(uuid, uuid, date, date)
  to authenticated, service_role;
