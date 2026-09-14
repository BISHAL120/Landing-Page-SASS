-- The workspace daily rollup broke for any workspace with more than one store.
--
-- The revenue subquery selected `s.store_id` and grouped by
-- `(s.workspace_id, s.day, s.store_id)`, producing one row per store per day -
-- then left-joined it on `(workspace_id, day)` and inserted into a table keyed
-- by `(workspace_id, day)` with `on conflict ... do update`. Two stores with
-- revenue on the same day therefore proposed two rows for one key, and Postgres
-- aborts with "ON CONFLICT DO UPDATE command cannot affect row a second time".
--
-- Because it is a single statement, the whole rollup transaction rolled back -
-- the store-level and provider-level inserts with it - so reporting silently
-- stopped rebuilding for every tenant, not just the multi-store one.
--
-- The fix aggregates per currency across the workspace's stores first, and only
-- then collects the map. That also removes a second latent fault: aggregating
-- straight into `jsonb_object_agg` across stores raises a duplicate-key error
-- when two stores traded in the same currency.
--
-- This is a corrected replacement, not an edit of a shipped migration.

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
    -- Summed per currency across the workspace's stores, then collected into one
    -- map. Grouping by store here would emit one row per store and violate the
    -- `(workspace_id, day)` conflict target, aborting the rollup for every
    -- tenant; aggregating straight into `jsonb_object_agg` would raise a
    -- duplicate-key error whenever two stores traded in the same currency.
    select
      per_currency.workspace_id,
      per_currency.day,
      jsonb_object_agg(per_currency.currency, per_currency.total) as revenue_by_currency
    from (
      select
        s.workspace_id,
        s.day,
        entry.key as currency,
        sum(entry.value::bigint) as total
      from public.report_store_daily s
      cross join lateral jsonb_each_text(s.revenue_by_currency) as entry(key, value)
      where s.day between p_from and p_to
      group by s.workspace_id, s.day, entry.key
    ) per_currency
    group by per_currency.workspace_id, per_currency.day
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
