-- Phase E1: byte-scale usage limits must be bigint, not integer.
--
-- Phase D found that `initialize_workspace_entitlements(workspace, 'PREMIUM')`
-- fails: Premium's `storage.bytes` entitlement is 50 GB (53,687,091,200
-- bytes), and every reader/writer of a plan limit cast the JSON number to
-- `integer` and stored it in `integer` columns. int4 tops out at 2,147,483,647
-- (~2 GB), so Premium could never initialise and `refresh_workspace_limits`
-- silently skipped the byte-scale limit to avoid the same overflow.
--
-- This migration widens the whole usage-limit path to bigint:
--   - `usage_counters.hard_limit`, `used`, `reserved`
--   - `usage_reservations.amount`
--   - `limit_value_of(jsonb)`, `get_limit(uuid, text)`, `get_usage(uuid, text)`
--     return types and the `reserve_usage` amount parameter
--   - the entitlement casts in `initialize_workspace_entitlements`,
--     `ensure_usage_period` and `get_usage`
--   - `refresh_workspace_limits`, which no longer needs the int4 skip guard
--
-- Columns that hold counts (orders, stores, products, reporting counters,
-- `order_sequence`, plan limits for counts) stay integer: their ceilings are
-- nowhere near int4. `product_images.byte_size` and the storage measurement
-- (`workspace_storage_bytes`) were already bigint, and are unchanged.
--
-- Generated-baseline consistency: `scripts/build-baseline.ts` applies the same
-- transformation while replaying `supabase/migrations/`, so
-- `db/migrations/0002_baseline.sql` already carries the bigint shapes and a
-- fresh database is correct before this file runs (the ALTERs are then a
-- no-op). This file exists for databases applied before the fix, and the two
-- paths are checked by `tests/units/entitlements-bigint.ts` and
-- `pnpm check:schema:apply`.

alter table public."usage_counters"
  alter column "hard_limit" type bigint,
  alter column "used" type bigint,
  alter column "reserved" type bigint;

alter table public."usage_reservations"
  alter column "amount" type bigint;

-- Return-type and parameter-type changes cannot use CREATE OR REPLACE: it
-- would either fail (return type) or create a second overload (argument type).
drop function if exists public.limit_value_of(jsonb);
drop function if exists public.get_limit(uuid, text);
drop function if exists public.get_usage(uuid, text);
drop function if exists public.reserve_usage(uuid, text, integer, text, boolean);
drop function if exists public.reserve_usage(uuid, text, integer, text);

CREATE OR REPLACE FUNCTION public.limit_value_of(raw jsonb)
 RETURNS bigint
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when raw is null or jsonb_typeof(raw) = 'null' then null
    when jsonb_typeof(raw) = 'number' then (raw)::bigint
    else null
  end;
$function$;

CREATE OR REPLACE FUNCTION public.get_limit(target_workspace_id uuid, target_resource_key text)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  entitlement record;
begin
  select * into entitlement
  from public.get_entitlement(target_workspace_id, target_resource_key);

  if entitlement.granted is not true then
    raise exception 'Feature % is not granted to this workspace', target_resource_key
      using errcode = 'P0005';
  end if;

  -- Nil (no ceiling). SQL NULL for the absent-row case, JSON null for the
  -- stored "unlimited" value; both mean the same thing here.
  if entitlement.value is null or jsonb_typeof(entitlement.value) = 'null' then
    return null;
  end if;

  if jsonb_typeof(entitlement.value) <> 'number' then
    raise exception 'Feature % is not a numeric limit', target_resource_key
      using errcode = 'P0006';
  end if;

  return (entitlement.value)::bigint;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_usage(target_workspace_id uuid, target_resource_key text)
 RETURNS TABLE(used bigint, reserved bigint, hard_limit bigint, remaining bigint, period_start timestamp with time zone, period_end timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  entitlement record;
begin
  -- SECURITY DEFINER bypasses RLS, so the tenant check must be explicit.
  perform public.assert_usage_access(target_workspace_id);

  return query
  select
    c.used,
    c.reserved,
    c.hard_limit,
    case
      when c.hard_limit is null then null
      else greatest(c.hard_limit - c.used - c.reserved, 0)
    end,
    c.period_start,
    c.period_end
  from public.usage_counters c
  where c.workspace_id = target_workspace_id
    and c.resource_key = target_resource_key
    and c.period_start <= now()
    and c.period_end > now()
  limit 1;

  if found then
    return;
  end if;

  -- No open counter. Fall back to the entitlement so the caller still sees the
  -- limit it will be held to, with zero consumption.
  select * into entitlement
  from public.get_entitlement(target_workspace_id, target_resource_key);

  if entitlement.granted is not true then
    return;
  end if;

  return query
  select
    0,
    0,
    case
      when entitlement.value is null then null
      when jsonb_typeof(entitlement.value) = 'number' then (entitlement.value)::bigint
      else null
    end,
    case
      when entitlement.value is null then null
      when jsonb_typeof(entitlement.value) = 'number' then (entitlement.value)::bigint
      else null
    end,
    date_trunc('month', now()),
    date_trunc('month', now()) + interval '1 month';
end;
$function$;

CREATE OR REPLACE FUNCTION public.reserve_usage(target_workspace_id uuid, target_resource_key text, amount bigint, idempotency_key text, p_allow_overage boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  counter public.usage_counters;
  existing_id uuid;
  reservation_id uuid;
begin
  perform public.assert_usage_access(target_workspace_id);

  if amount is null or amount <= 0 then
    raise exception 'Reservation amount must be positive' using errcode = '22023';
  end if;

  if idempotency_key is null or length(trim(idempotency_key)) = 0 then
    raise exception 'An idempotency key is required' using errcode = '22023';
  end if;

  -- Serialise concurrent calls carrying the same key before the read below.
  perform pg_advisory_xact_lock(
    hashtext(target_workspace_id::text || ':' || idempotency_key)
  );

  select r.id into existing_id
  from public.usage_reservations r
  where r.workspace_id = target_workspace_id
    and r.idempotency_key = reserve_usage.idempotency_key;

  if existing_id is not null then
    return existing_id;
  end if;

  -- Self-heal a lapsed period so a missing rollover job cannot block the
  -- workspace. Returns immediately when the period is already open.
  perform public.ensure_usage_period(target_workspace_id);

  select c.* into counter
  from public.usage_counters c
  where c.workspace_id = target_workspace_id
    and c.resource_key = target_resource_key
    and c.period_start <= now()
    and c.period_end > now()
  for update;

  -- Still possible when the resource is not metered on this plan, which is a
  -- different problem from a lapsed period.
  if counter.id is null then
    raise exception 'No usage counter for %', target_resource_key
      using errcode = 'P0004';
  end if;

  -- Blocks by default, and that default is what every other metered resource
  -- relies on: a second store, a fourth teammate or a larger upload has no
  -- meaning past the limit, so refusing is the only sensible answer.
  --
  -- `p_allow_overage` exists for exactly one caller. An order past the monthly
  -- limit is still a sale, and turning a shopper away is a worse outcome than
  -- showing the merchant a locked row - so `create_order` records the slot anyway
  -- and withholds the order from them instead.
  if not coalesce(p_allow_overage, false)
     and counter.hard_limit is not null
     and counter.used + counter.reserved + amount > counter.hard_limit then
    raise exception 'Usage limit reached for %', target_resource_key
      using errcode = 'P0003';
  end if;

  update public.usage_counters
  set reserved = reserved + amount
  where id = counter.id;

  insert into public.usage_reservations (
    workspace_id, counter_id, resource_key, idempotency_key, amount, state
  )
  values (
    target_workspace_id, counter.id, target_resource_key, idempotency_key, amount, 'RESERVED'
  )
  returning id into reservation_id;

  return reservation_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.initialize_workspace_entitlements(target_workspace_id uuid, target_plan_key text DEFAULT 'FREE'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  plan_version uuid;
  -- Prefixed so these cannot collide with the column names referenced in the
  -- `on conflict (...)` clauses below, which would otherwise be ambiguous.
  v_period_start timestamptz := date_trunc('month', now());
  v_period_end timestamptz := date_trunc('month', now()) + interval '1 month';
begin
  select pv.id into plan_version
  from public.plans p
  join public.plan_versions pv on pv.plan_id = p.id
  where p.key = target_plan_key
    and pv.lifecycle = 'PUBLISHED'
  order by pv.version desc
  limit 1;

  if plan_version is null then
    raise exception 'No published plan version for %', target_plan_key
      using errcode = 'P0009';
  end if;

  insert into public.subscriptions (
    workspace_id, plan_version_id, status, current_period_start, current_period_end
  )
  values (
    target_workspace_id, plan_version, 'ACTIVE', v_period_start, v_period_end
  )
  on conflict (workspace_id) do nothing;

  insert into public.usage_periods (workspace_id, period_start, period_end)
  values (target_workspace_id, v_period_start, v_period_end)
  on conflict (workspace_id, period_start) do nothing;

  -- Counters snapshot the limit at period open. A later plan change affects the
  -- next period, which is why the limit is copied rather than joined.
  insert into public.usage_counters (
    workspace_id, resource_key, period_start, period_end, hard_limit
  )
  select
    target_workspace_id,
    fd.key,
    v_period_start,
    v_period_end,
    case
      when pe.value is null or jsonb_typeof(pe.value) = 'null' then null
      when jsonb_typeof(pe.value) = 'number' then (pe.value)::bigint
      else null
    end
  from public.feature_definitions fd
  join public.plan_entitlements pe
    on pe.feature_key = fd.key
   and pe.plan_version_id = plan_version
  where fd.is_metered
  on conflict (workspace_id, resource_key, period_start) do nothing;

  insert into public.tenant_databases (workspace_id, storage_mode, provisioning_status)
  values (target_workspace_id, 'SHARED', 'READY')
  on conflict (workspace_id) do nothing;

  return target_workspace_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.ensure_usage_period(target_workspace_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  plan_version uuid;
  v_period_start timestamptz := date_trunc('month', now());
  v_period_end timestamptz := date_trunc('month', now()) + interval '1 month';
  existing_period uuid;
begin
  perform public.assert_usage_access(target_workspace_id);

  select p.id into existing_period
  from public.usage_periods p
  where p.workspace_id = target_workspace_id
    and p.period_start <= now()
    and p.period_end > now()
  limit 1;

  if existing_period is not null then
    return existing_period;
  end if;

  -- One caller at a time per workspace, so two simultaneous requests cannot
  -- both decide the period is missing.
  perform pg_advisory_xact_lock(hashtext(target_workspace_id::text || ':usage-period'));

  -- Re-check under the lock.
  select p.id into existing_period
  from public.usage_periods p
  where p.workspace_id = target_workspace_id
    and p.period_start <= now()
    and p.period_end > now()
  limit 1;

  if existing_period is not null then
    return existing_period;
  end if;

  -- Close out anything that has lapsed, so a gap in the history is visible
  -- rather than looking like the workspace simply stopped being metered.
  update public.usage_periods
  set closed_at = coalesce(closed_at, now())
  where workspace_id = target_workspace_id
    and period_end <= now()
    and closed_at is null;

  -- Upsert rather than insert: a period that lapsed while still starting in the
  -- current month (a trial window, or a short first period) already occupies
  -- this period_start, so a plain insert would conflict and silently do
  -- nothing, leaving the workspace with no open counter.
  --
  -- used/reserved are deliberately untouched - within one window, consumption
  -- already recorded must survive the reopen.
  insert into public.usage_periods (workspace_id, period_start, period_end)
  values (target_workspace_id, v_period_start, v_period_end)
  on conflict (workspace_id, period_start) do update
    set period_end = excluded.period_end,
        closed_at = null;

  -- Limits come from whatever the workspace is subscribed to *now*. A plan
  -- change mid-cycle therefore takes effect from the next period, which is what
  -- the snapshot-on-open behaviour of usage_counters is for.
  plan_version := public.active_plan_version_id(target_workspace_id);

  if plan_version is not null then
    insert into public.usage_counters (
      workspace_id, resource_key, period_start, period_end, hard_limit
    )
    select
      target_workspace_id,
      fd.key,
      v_period_start,
      v_period_end,
      case
        when pe.value is null or jsonb_typeof(pe.value) = 'null' then null
        when jsonb_typeof(pe.value) = 'number' then (pe.value)::bigint
        else null
      end
    from public.feature_definitions fd
    join public.plan_entitlements pe
      on pe.feature_key = fd.key
     and pe.plan_version_id = plan_version
    where fd.is_metered
    on conflict (workspace_id, resource_key, period_start) do update
      set period_end = excluded.period_end,
          hard_limit = excluded.hard_limit;
  end if;

  select p.id into existing_period
  from public.usage_periods p
  where p.workspace_id = target_workspace_id
    and p.period_start = v_period_start
  limit 1;

  return existing_period;
end;
$function$;

CREATE OR REPLACE FUNCTION public.refresh_workspace_limits(target_workspace_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  plan_version uuid;
  feature record;
  grant_value jsonb;
  plan_value jsonb;
  effective jsonb;
begin
  plan_version := public.active_plan_version_id(target_workspace_id);

  if plan_version is null then
    return;
  end if;

  for feature in
    select fd.key from public.feature_definitions fd where fd.is_metered
  loop
    select g.value into grant_value
    from public.entitlement_grants g
    where g.workspace_id = target_workspace_id
      and g.feature_key = feature.key
      and g.revoked_at is null
      and g.starts_at <= now()
      and (g.ends_at is null or g.ends_at > now())
    order by g.created_at desc
    limit 1;

    if found then
      effective := grant_value;
    else
      select pe.value into plan_value
      from public.plan_entitlements pe
      where pe.plan_version_id = plan_version
        and pe.feature_key = feature.key;

      if not found then
        continue;
      end if;

      effective := plan_value;
    end if;

    -- Counters hold a bigint (migration 0005), so byte-scale limits such
    -- as storage.bytes (50 GB on Premium) fit and propagate normally.
    if jsonb_typeof(effective) = 'number' then
      if (effective)::numeric > 9223372036854775807
         or (effective)::numeric < -9223372036854775808 then
        continue;
      end if;
    end if;

    update public.usage_counters c
    set hard_limit = public.limit_value_of(effective)
    where c.workspace_id = target_workspace_id
      and c.resource_key = feature.key
      and c.period_start <= now()
      and c.period_end > now();
  end loop;
end;
$function$;
