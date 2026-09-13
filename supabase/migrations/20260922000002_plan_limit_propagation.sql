-- Make a plan or grant change reach the workspaces already on it.
--
-- Limits are enforced against `usage_counters.hard_limit`, a snapshot taken when
-- the usage period opened. That snapshot is what `reserve_usage` reads and what
-- the dashboard's allowance is computed from, so an operator editing a plan
-- limit changed the plan but not what any existing workspace was actually held
-- to: the operator saw the new number, the customer kept the old one until the
-- next period opened.
--
-- The snapshot itself is worth keeping - it is what stops a mid-cycle plan edit
-- from silently rewriting terms already in force. What was missing is the
-- propagation step: when the thing the snapshot was taken from changes, the open
-- counter is re-derived. That is what this migration adds, as triggers, so it
-- holds for every path that moves a subscription or changes a grant rather than
-- only the admin RPCs that exist today.

/** A limit value as the counters store it: null means unlimited. */
create or replace function public.limit_value_of(raw jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when raw is null or jsonb_typeof(raw) = 'null' then null
    when jsonb_typeof(raw) = 'number' then (raw)::integer
    else null
  end;
$$;

/**
 * Re-derives the open period's limits for one workspace.
 *
 * A grant wins over the plan, matching `get_entitlement` - so a support grant
 * on a metered limit takes effect immediately too. A metered feature neither
 * granted nor on the plan is left alone rather than zeroed: `reserve_usage`
 * already refuses it, and writing a counter would turn an absent feature into a
 * "0 of 0 used" meter on the dashboard.
 *
 * Only open periods are touched. A closed period is history, and the next one is
 * opened by `ensure_usage_period` from whatever the workspace is subscribed to
 * then, so there is nothing to back-propagate.
 */
create or replace function public.refresh_workspace_limits(
  target_workspace_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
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

    -- Counters hold an integer, and a byte-scale limit (storage.bytes is 5 GB on
    -- Standard) is larger than one. Such a limit is not enforced through a
    -- counter anyway - the app measures real objects - so leave its counter
    -- alone rather than overflowing and failing the plan change outright.
    if jsonb_typeof(effective) = 'number' then
      if (effective)::numeric > 2147483647
         or (effective)::numeric < -2147483648 then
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
$$;

revoke execute on function public.refresh_workspace_limits(uuid)
  from public, anon, authenticated;
grant execute on function public.refresh_workspace_limits(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Propagation
-- ---------------------------------------------------------------------------

-- A subscription moving to another version: plan re-save with subscribers
-- applied, an upgrade, or a downgrade.
create or replace function public.refresh_limits_on_subscription_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.refresh_workspace_limits(new.workspace_id);
  return null;
end;
$$;

drop trigger if exists subscriptions_refresh_limits on public.subscriptions;
create trigger subscriptions_refresh_limits
after update of plan_version_id on public.subscriptions
for each row
when (old.plan_version_id is distinct from new.plan_version_id)
execute function public.refresh_limits_on_subscription_change();

-- A grant or a revocation, including expiry-driven edits made by a job.
create or replace function public.refresh_limits_on_grant_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace uuid;
begin
  target_workspace := case
    when tg_op = 'DELETE' then old.workspace_id
    else new.workspace_id
  end;

  perform public.refresh_workspace_limits(target_workspace);
  return null;
end;
$$;

drop trigger if exists entitlement_grants_refresh_limits
  on public.entitlement_grants;
create trigger entitlement_grants_refresh_limits
after insert or update or delete on public.entitlement_grants
for each row
execute function public.refresh_limits_on_grant_change();

-- A version's own entitlements edited in place, rather than through a new
-- version. Every workspace subscribed to that version is affected.
create or replace function public.refresh_limits_on_entitlement_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_version uuid;
begin
  target_version := case
    when tg_op = 'DELETE' then old.plan_version_id
    else new.plan_version_id
  end;

  perform public.refresh_workspace_limits(s.workspace_id)
  from public.subscriptions s
  where s.plan_version_id = target_version;

  return null;
end;
$$;

drop trigger if exists plan_entitlements_refresh_limits
  on public.plan_entitlements;
create trigger plan_entitlements_refresh_limits
after insert or update or delete on public.plan_entitlements
for each row
execute function public.refresh_limits_on_entitlement_change();

-- ---------------------------------------------------------------------------
-- Backfill
-- ---------------------------------------------------------------------------
-- Workspaces whose limit was changed before this existed are still holding the
-- old snapshot. Re-derive every open period once, so the fix applies to them
-- without waiting for the next plan save.

do $$
declare
  workspace record;
begin
  for workspace in
    select distinct p.workspace_id
    from public.usage_periods p
    where p.period_start <= now()
      and p.period_end > now()
  loop
    perform public.refresh_workspace_limits(workspace.workspace_id);
  end loop;
end
$$;
