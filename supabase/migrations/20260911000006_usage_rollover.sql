-- Usage-period rollover, and two grant corrections.
--
-- Why this is needed now rather than with the scheduled-job phase: usage
-- counters are keyed by period, and `reserve_usage` looks for the counter whose
-- period contains `now()`. Once a period lapses and no job has opened the next
-- one, there is no such counter and every metered operation fails with
-- "No open usage period". New workspaces are unaffected because provisioning
-- opens their first period, so the failure only appears for existing
-- workspaces on the first day of a month - the worst possible time to discover
-- it.
--
-- The scheduled job remains the right way to roll periods over on time. This
-- makes the write path self-heal so the product cannot hard-stop in the gap.

-- Opens the period containing `now()` if it is missing, closing any lapsed one.
-- Idempotent, and safe to call concurrently: the advisory lock serialises
-- callers for one workspace, and the unique constraints on
-- (workspace_id, period_start) and (workspace_id, resource_key, period_start)
-- are the backstop.
create or replace function public.ensure_usage_period(target_workspace_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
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
        when jsonb_typeof(pe.value) = 'number' then (pe.value)::integer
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
$$;

-- `reserve_usage` now opens the current period if it has lapsed, instead of
-- failing outright.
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

-- Reads must not write.
--
-- A Server Component cannot perform database writes (Next.js refuses cookie
-- writes during render, and a render that mutates is a latent race), so the
-- dashboard cannot call ensure_usage_period(). Instead, a missing counter is
-- reported as "nothing used yet in the current limits", which is the truthful
-- answer: the period has reset.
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
      when jsonb_typeof(entitlement.value) = 'number' then (entitlement.value)::integer
      else null
    end,
    case
      when entitlement.value is null then null
      when jsonb_typeof(entitlement.value) = 'number' then (entitlement.value)::integer
      else null
    end,
    date_trunc('month', now()),
    date_trunc('month', now()) + interval '1 month';
end;
$$;

-- ---------------------------------------------------------------------------
-- Grant corrections
-- ---------------------------------------------------------------------------

-- Read-only check, so it is safe to mark stable: it lets the planner evaluate
-- it once per statement rather than treating it as a write.
create or replace function public.assert_usage_access(target_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  if (select auth.uid()) is not null
     and not public.is_workspace_member(target_workspace_id, 'STAFF') then
    raise exception 'Not authorized for this workspace' using errcode = '42501';
  end if;
end;
$$;

-- Internal helper. It was granted to `authenticated`, which let any signed-in
-- user read another workspace's plan_version_id. Nothing in the application
-- calls it from a client; `get_entitlement` reaches it as the function owner.
revoke execute on function public.active_plan_version_id(uuid) from authenticated;

-- `ensure_usage_period` writes, so clients must not call it directly; it is
-- reached through `reserve_usage`. The scheduler will use the service role.
revoke execute on function public.ensure_usage_period(uuid) from public, anon, authenticated;
