-- Writing plans, for a platform operator.
--
-- Every function here is guarded by `is_platform_admin()` and writes an audit row.
-- That guard reads `auth.uid()`, which means these are called **with the
-- operator's own session** rather than the service role: a service-role call has
-- no `auth.uid()` and would be refused by the very check that makes them safe.
-- They are SECURITY DEFINER, so the write happens as the owner regardless of the
-- `select`-only grants the API has on these tables.
--
-- Nothing here is reachable by a merchant. RLS grants `authenticated` no INSERT
-- or UPDATE on plans, plan_versions, plan_prices or plan_entitlements, so the
-- only door is a function that checks who is knocking.

/**
 * Saves a plan: its name, its prices and its entitlement matrix.
 *
 * Creates a **new version** rather than editing the current one. A subscription
 * names the version it agreed to, so editing in place would silently rewrite the
 * terms of everyone already on the plan and destroy the record of what they were
 * promised. Old versions are kept forever.
 *
 * `p_apply_to_subscribers` is the "make it live now" switch: it repoints the
 * workspace subscriptions that are on any version of this plan at the new one.
 * Defaults to true because that is what an operator expects when they press save
 * - and it is a parameter rather than a hard-coded behaviour so that a real
 * price change can be staged and applied deliberately instead.
 */
create or replace function public.admin_save_plan(
  p_plan_id uuid,
  p_name text,
  p_description text,
  p_sort_order integer,
  p_prices jsonb,
  p_entitlements jsonb,
  p_apply_to_subscribers boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_version integer;
  new_version_id uuid;
  previous_version_id uuid;
  price jsonb;
  price_amount integer;
  entitlement record;
  affected integer := 0;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_name is null or length(trim(p_name)) = 0 then
    raise exception 'A plan needs a name' using errcode = '22023';
  end if;

  if not exists (select 1 from public.plans p where p.id = p_plan_id) then
    raise exception 'Unknown plan' using errcode = '22023';
  end if;

  if p_prices is null or jsonb_typeof(p_prices) <> 'array' or jsonb_array_length(p_prices) = 0 then
    raise exception 'A plan needs at least one price' using errcode = '22023';
  end if;

  if p_entitlements is null or jsonb_typeof(p_entitlements) <> 'object' then
    raise exception 'Entitlements must be an object' using errcode = '22023';
  end if;

  -- The plan's own row: name and description are not versioned, because they are
  -- what the plan *is* rather than what it promises.
  update public.plans
  set name = trim(p_name),
      description = nullif(trim(coalesce(p_description, '')), ''),
      sort_order = coalesce(p_sort_order, sort_order)
  where id = p_plan_id;

  select pv.id into previous_version_id
  from public.plan_versions pv
  where pv.plan_id = p_plan_id
  order by pv.version desc
  limit 1;

  select coalesce(max(pv.version), 0) + 1 into next_version
  from public.plan_versions pv
  where pv.plan_id = p_plan_id;

  insert into public.plan_versions (plan_id, version, lifecycle, effective_from)
  values (p_plan_id, next_version, 'PUBLISHED', now())
  returning id into new_version_id;

  -- The version it replaces keeps its lifecycle and gains an end date. It is
  -- never retired: `plan_versions_select_published` filters reads to PUBLISHED,
  -- so retiring one would make the dashboard's plan lookup return null for every
  -- workspace still pointing at it - their plan badge would simply disappear.
  if previous_version_id is not null then
    update public.plan_versions
    set effective_to = now()
    where id = previous_version_id
      and effective_to is null;
  end if;

  for price in select * from jsonb_array_elements(p_prices)
  loop
    -- `amountMinor` is the key the application sends, `amount_minor` the one
    -- somebody calling this by hand from SQL would reach for. Accepting both
    -- costs a coalesce and removes a class of "it silently refused my price".
    price_amount := coalesce(
      price ->> 'amountMinor', price ->> 'amount_minor'
    )::integer;

    if price_amount is null or price_amount < 0 then
      raise exception 'A price cannot be negative' using errcode = '22023';
    end if;

    insert into public.plan_prices (
      plan_version_id, currency, interval, amount_minor, active
    )
    values (
      new_version_id,
      upper(coalesce(price ->> 'currency', 'USD')),
      (coalesce(price ->> 'interval', 'MONTHLY'))::public.plan_interval,
      price_amount,
      true
    );
  end loop;

  for entitlement in
    select key, value from jsonb_each(p_entitlements)
  loop
    insert into public.plan_entitlements (plan_version_id, feature_key, value)
    values (
      new_version_id,
      entitlement.key,
      -- A JSON null means unlimited, which this schema stores as SQL NULL. The
      -- two are not the same thing and the distinction is load-bearing.
      case
        when entitlement.value = 'null'::jsonb then null
        else entitlement.value
      end
    );
  end loop;

  if coalesce(p_apply_to_subscribers, true) then
    update public.subscriptions s
    set plan_version_id = new_version_id
    where s.plan_version_id in (
      select pv.id from public.plan_versions pv where pv.plan_id = p_plan_id
    );

    get diagnostics affected = row_count;
  end if;

  insert into public.platform_audit_log (
    actor_id, actor_email, action, target_type, target_id, details
  )
  values (
    (select auth.uid()),
    (select p.email from public.profiles p where p.id = (select auth.uid())),
    'plan.saved',
    'plan',
    p_plan_id::text,
    jsonb_build_object(
      'name', trim(p_name),
      'version', next_version,
      'prices', p_prices,
      'entitlements', p_entitlements,
      'subscribersMoved', affected
    )
  );

  return new_version_id;
end;
$$;

/**
 * Adds or edits a feature definition.
 *
 * The entitlement matrix is only as useful as the list of things in it, and a
 * list that can only be changed by a migration is a list that will be changed by
 * a migration badly. `value_type` decides how the value is interpreted by
 * `can_use_feature` and `get_limit`, so it is validated against the enum rather
 * than taken on trust.
 */
create or replace function public.admin_save_feature(
  p_key text,
  p_name text,
  p_description text,
  p_value_type text,
  p_unit text default null,
  p_is_metered boolean default false
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_key text;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_key is null or p_key !~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$' then
    raise exception 'A feature key looks like resource.name' using errcode = '22023';
  end if;

  if p_value_type not in ('BOOLEAN', 'INTEGER', 'DECIMAL', 'ENUM') then
    raise exception 'Unsupported value type' using errcode = '22023';
  end if;

  -- A metered resource without a unit cannot be rendered or explained.
  if coalesce(p_is_metered, false) and coalesce(trim(p_unit), '') = '' then
    raise exception 'A metered resource needs a unit' using errcode = '22023';
  end if;

  insert into public.feature_definitions (
    key, name, description, value_type, unit, is_metered
  )
  values (
    p_key, trim(p_name), nullif(trim(coalesce(p_description, '')), ''),
    p_value_type::public.feature_value_type, nullif(trim(coalesce(p_unit, '')), ''),
    coalesce(p_is_metered, false)
  )
  on conflict (key) do update
    set name = excluded.name,
        description = excluded.description,
        value_type = excluded.value_type,
        unit = excluded.unit,
        is_metered = excluded.is_metered
  returning key into created_key;

  insert into public.platform_audit_log (
    actor_id, actor_email, action, target_type, target_id, details
  )
  values (
    (select auth.uid()),
    (select p.email from public.profiles p where p.id = (select auth.uid())),
    'feature.saved',
    'feature',
    created_key,
    jsonb_build_object(
      'name', trim(p_name),
      'valueType', p_value_type,
      'unit', p_unit,
      'isMetered', coalesce(p_is_metered, false)
    )
  );

  return created_key;
end;
$$;

revoke execute on function public.admin_save_plan(
  uuid, text, text, integer, jsonb, jsonb, boolean
) from public, anon;
grant execute on function public.admin_save_plan(
  uuid, text, text, integer, jsonb, jsonb, boolean
) to authenticated, service_role;

revoke execute on function public.admin_save_feature(
  text, text, text, text, text, boolean
) from public, anon;
grant execute on function public.admin_save_feature(
  text, text, text, text, text, boolean
) to authenticated, service_role;

/**
 * How many orders are withheld across the whole platform.
 *
 * Expressed as a set rather than by calling `is_order_withheld` per row: the
 * predicate and this share their logic, but an operator's overview should not pay
 * a function call for every order on the platform.
 */
create or replace function public.count_withheld_orders()
returns integer
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  total integer;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select coalesce(count(*), 0)::integer into total
  from public.orders o
  where o.order_sequence is not null
    and o.period_start >= date_trunc('month', now())
    and o.order_sequence > coalesce(
      public.merchant_order_limit(o.workspace_id), 2147483647
    );

  return total;
end;
$$;

revoke execute on function public.count_withheld_orders() from public, anon;
grant execute on function public.count_withheld_orders() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Yearly prices, so the pricing page keeps its toggle
-- ---------------------------------------------------------------------------
-- The landing page shows a monthly/yearly switch and, since it now reads the
-- catalogue rather than a hardcoded list, it hides that switch unless a yearly
-- price exists. These are the figures the hardcoded section was already showing
-- (roughly two months free); without them the switch disappears, which would be
-- a visible regression dressed up as a data change.
--
-- Idempotent: a plan version that already has a yearly price is left alone.

insert into public.plan_prices (plan_version_id, currency, interval, amount_minor, active)
select pv.id, 'USD', 'YEARLY', yearly.amount_minor, true
from public.plan_versions pv
join public.plans p on p.id = pv.plan_id
join (
  values
    ('FREE', 0),
    ('STANDARD', 2300),
    ('PREMIUM', 6300)
) as yearly(plan_key, amount_minor) on yearly.plan_key = p.key
where pv.lifecycle = 'PUBLISHED'
  and pv.version = (
    select max(v.version) from public.plan_versions v where v.plan_id = pv.plan_id
  )
  and not exists (
    select 1 from public.plan_prices pp
    where pp.plan_version_id = pv.id
      and pp.interval = 'YEARLY'
      and pp.currency = 'USD'
      and pp.active
  );
