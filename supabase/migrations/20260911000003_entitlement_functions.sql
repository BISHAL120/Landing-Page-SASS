-- Entitlement service (requirement 8.3).
--
-- Every feature and limit decision in the product passes through these
-- functions. Nothing else is permitted to look at a plan name, because that is
-- how "check the plan" logic drifts out of sync across a codebase.
--
-- Resolution order: an active super-admin grant wins over the plan, the plan
-- entitlement wins over nothing, and an absent row means "not granted".

-- The plan version a workspace is currently on.
--
-- Deliberately independent of subscription status: a suspended workspace keeps
-- its limits and data (requirement 9.3). Status governs dashboard *access*,
-- not what the workspace is entitled to.
create or replace function public.active_plan_version_id(target_workspace_id uuid)
returns uuid
language sql
security definer
set search_path = ''
stable
as $$
  select s.plan_version_id
  from public.subscriptions s
  where s.workspace_id = target_workspace_id
  limit 1;
$$;

-- Callers are either an authenticated member of the workspace, or the service
-- role (which has no auth.uid()). Public storefront flows run through server
-- code holding the service role, and must still pass a workspace id resolved
-- from trusted state rather than from the request.
--
-- Defined before its callers because every SECURITY DEFINER function below
-- needs it: bypassing RLS also bypasses the protection RLS was providing.
create or replace function public.assert_usage_access(target_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null
     and not public.is_workspace_member(target_workspace_id, 'STAFF') then
    raise exception 'Not authorized for this workspace' using errcode = '42501';
  end if;
end;
$$;

-- The effective value for one feature, and where it came from.
--
-- `granted = false` with a null value means the feature is not available at
-- all, which callers must distinguish from a granted "unlimited" (jsonb null).
create or replace function public.get_entitlement(
  target_workspace_id uuid,
  target_feature_key text
)
returns table (
  granted boolean,
  value jsonb,
  source text
)
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  grant_row public.entitlement_grants;
  plan_version uuid;
  plan_value jsonb;
begin
  -- SECURITY DEFINER bypasses RLS, so the tenant check has to be explicit here
  -- or this becomes a way to read another workspace's entitlements.
  perform public.assert_usage_access(target_workspace_id);

  -- An active grant overrides the plan. This is how support extends a limit
  -- for a customer without issuing a new plan version.
  select g.* into grant_row
  from public.entitlement_grants g
  where g.workspace_id = target_workspace_id
    and g.feature_key = target_feature_key
    and g.revoked_at is null
    and g.starts_at <= now()
    and (g.ends_at is null or g.ends_at > now())
  order by g.created_at desc
  limit 1;

  if grant_row.id is not null then
    return query select true, grant_row.value, 'GRANT'::text;
    return;
  end if;

  plan_version := public.active_plan_version_id(target_workspace_id);

  if plan_version is null then
    return query select false, null::jsonb, 'NONE'::text;
    return;
  end if;

  select pe.value into plan_value
  from public.plan_entitlements pe
  where pe.plan_version_id = plan_version
    and pe.feature_key = target_feature_key;

  if not found then
    return query select false, null::jsonb, 'NONE'::text;
    return;
  end if;

  return query select true, plan_value, 'PLAN'::text;
end;
$$;

-- Is this feature available to the workspace?
--
-- Numeric entitlements count as available when the limit is greater than zero;
-- an unlimited (jsonb null) entitlement is always available.
create or replace function public.can_use_feature(
  target_workspace_id uuid,
  target_feature_key text
)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select case
    when e.granted is not true then false
    when e.value is null then true
    when jsonb_typeof(e.value) = 'boolean' then (e.value)::boolean
    when jsonb_typeof(e.value) = 'number' then (e.value)::numeric > 0
    else false
  end
  from public.get_entitlement(target_workspace_id, target_feature_key) e;
$$;

-- The numeric limit for a metered resource. Null means unlimited.
--
-- Raises rather than returning 0 for a non-numeric feature, so a programming
-- mistake surfaces instead of silently blocking a customer.
create or replace function public.get_limit(
  target_workspace_id uuid,
  target_resource_key text
)
returns integer
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  entitlement record;
begin
  select * into entitlement
  from public.get_entitlement(target_workspace_id, target_resource_key);

  if entitlement.granted is not true then
    raise exception 'Feature % is not granted to this workspace', target_resource_key
      using errcode = 'P0005';
  end if;

  if entitlement.value is null then
    return null;
  end if;

  if jsonb_typeof(entitlement.value) <> 'number' then
    raise exception 'Feature % is not a numeric limit', target_resource_key
      using errcode = 'P0006';
  end if;

  return (entitlement.value)::integer;
end;
$$;

-- Current consumption for a metered resource in the open period.
create or replace function public.get_usage(
  target_workspace_id uuid,
  target_resource_key text
)
returns table (
  used integer,
  reserved integer,
  hard_limit integer,
  remaining integer,
  period_start timestamptz,
  period_end timestamptz
)
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  -- As above: SECURITY DEFINER means RLS is not doing this for us.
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
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic reservation (requirements 8.4, 27.2)
-- ---------------------------------------------------------------------------

-- Holds capacity against a metered limit while the work is in flight.
--
-- Two concurrency hazards are handled here:
--
--   1. Two simultaneous checkouts both reading the same `used` value and both
--      concluding they fit. The `for update` on the counter row serialises
--      them, so the second one sees the first one's reservation.
--
--   2. A retried request consuming the limit twice. The advisory lock plus the
--      unique idempotency key make a repeat call return the original
--      reservation instead of taking more capacity.
create or replace function public.reserve_usage(
  target_workspace_id uuid,
  target_resource_key text,
  amount integer,
  idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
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

  select c.* into counter
  from public.usage_counters c
  where c.workspace_id = target_workspace_id
    and c.resource_key = target_resource_key
    and c.period_start <= now()
    and c.period_end > now()
  for update;

  if counter.id is null then
    raise exception 'No open usage period for %', target_resource_key
      using errcode = 'P0004';
  end if;

  if counter.hard_limit is not null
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
$$;

-- Converts a held reservation into committed consumption.
--
-- Only reserved capacity moves, so a commit never needs to re-check the limit:
-- the capacity was already carved out by reserve_usage.
create or replace function public.commit_usage(
  reservation_id uuid,
  resource_id text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reservation public.usage_reservations;
begin
  select * into reservation
  from public.usage_reservations r
  where r.id = commit_usage.reservation_id
  for update;

  if reservation.id is null then
    raise exception 'Unknown reservation' using errcode = 'P0007';
  end if;

  perform public.assert_usage_access(reservation.workspace_id);

  -- Idempotent: a repeated commit is a no-op rather than double-counting.
  if reservation.state = 'COMMITTED' then
    return;
  end if;

  if reservation.state = 'RELEASED' then
    raise exception 'Reservation was already released' using errcode = 'P0008';
  end if;

  update public.usage_counters
  set reserved = greatest(reserved - reservation.amount, 0),
      used = used + reservation.amount
  where id = reservation.counter_id;

  update public.usage_reservations
  set state = 'COMMITTED',
      resource_id = coalesce(commit_usage.resource_id, usage_reservations.resource_id),
      finalized_at = now()
  where id = reservation.id;
end;
$$;

-- Returns held capacity to the workspace when the work failed or was cancelled.
create or replace function public.release_usage(reservation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reservation public.usage_reservations;
begin
  select * into reservation
  from public.usage_reservations r
  where r.id = release_usage.reservation_id
  for update;

  if reservation.id is null then
    raise exception 'Unknown reservation' using errcode = 'P0007';
  end if;

  perform public.assert_usage_access(reservation.workspace_id);

  -- Committed usage is permanent; releasing it would let callers claw back
  -- consumption after the fact.
  if reservation.state <> 'RESERVED' then
    return;
  end if;

  update public.usage_counters
  set reserved = greatest(reserved - reservation.amount, 0)
  where id = reservation.counter_id;

  update public.usage_reservations
  set state = 'RELEASED',
      finalized_at = now()
  where id = reservation.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Provisioning
-- ---------------------------------------------------------------------------

-- Creates the subscription, usage period and counters for a workspace.
--
-- Idempotent so onboarding can be retried safely (requirement 12.1: partial
-- onboarding must resume rather than duplicate).
create or replace function public.initialize_workspace_entitlements(
  target_workspace_id uuid,
  target_plan_key text default 'FREE'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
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
      when jsonb_typeof(pe.value) = 'number' then (pe.value)::integer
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
$$;

-- A slug must be checked without RLS, because the workspace that already owns
-- it is invisible to the person asking.
create or replace function public.workspace_slug_available(candidate_slug text)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select not exists (
    select 1 from public.workspaces w where w.slug = lower(candidate_slug)
  );
$$;

-- Replaces the version from migration 0003 so that creating a workspace also
-- provisions its subscription, usage period and tenant registry row.
create or replace function public.create_workspace(
  workspace_name text,
  workspace_slug text
)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  normalized_slug text := lower(trim(workspace_slug));
  created public.workspaces;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  insert into public.workspaces (name, slug, created_by)
  values (trim(workspace_name), normalized_slug, current_user_id)
  returning * into created;

  insert into public.workspace_memberships (workspace_id, user_id, role, status)
  values (created.id, current_user_id, 'OWNER', 'ACTIVE');

  perform public.initialize_workspace_entitlements(created.id, 'FREE');

  return created;
end;
$$;
