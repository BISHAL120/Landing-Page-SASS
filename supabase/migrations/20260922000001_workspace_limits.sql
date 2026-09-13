-- How many workspaces one account may create.
--
-- Every workspace is provisioned on its own FREE plan, so without this a free
-- account can create workspaces without limit — each one another FREE tenant
-- with its own storefront, storage and orders. The limit is per account (the
-- user who created them) and comes from the highest `workspaces.max` among the
-- plans that account is subscribed to, falling back to the published FREE plan
-- for a brand-new account.
--
-- It is a normal feature definition, so the value is editable per plan from
-- /admin/plans rather than hard-coded here.

insert into public.feature_definitions (
  key, name, description, value_type, unit, is_metered, enforcement
)
values (
  'workspaces.max',
  'Workspaces',
  'Workspaces one account may own',
  'INTEGER',
  'workspaces',
  true,
  'BLOCK'
)
on conflict (key) do nothing;

-- Explicit limits for the seeded plan versions; admins change these from the
-- plan editor. `on conflict do nothing` keeps a value an operator already set.
insert into public.plan_entitlements (plan_version_id, feature_key, value)
select pv.id, 'workspaces.max', seed.value::jsonb
from public.plans p
join public.plan_versions pv
  on pv.plan_id = p.id
 and pv.lifecycle = 'PUBLISHED'
join (
  values ('FREE', '1'), ('STANDARD', '3'), ('PREMIUM', '10')
) as seed(plan_key, value) on seed.plan_key = p.key
where pv.version = (
  select max(latest.version)
  from public.plan_versions latest
  where latest.plan_id = p.id
)
on conflict (plan_version_id, feature_key) do nothing;

-- ---------------------------------------------------------------------------
-- The rule
-- ---------------------------------------------------------------------------

/**
 * The number of workspaces an account may own, or null for unlimited.
 *
 * Takes the *highest* allowance among the plans the account is subscribed to, so
 * upgrading any one workspace raises the account's ceiling — a paid workspace is
 * a paid account. An account with no subscription at all (about to create its
 * first workspace) falls back to the published FREE plan.
 */
create or replace function public.user_workspace_limit(target_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  plan_count integer;
  unlimited boolean;
  best integer;
begin
  if target_user_id is null then
    return 1;
  end if;

  select
    count(*),
    bool_or(pe.value is null or jsonb_typeof(pe.value) = 'null'),
    max(
      case
        when jsonb_typeof(pe.value) = 'number' then (pe.value)::integer
      end
    )
  into plan_count, unlimited, best
  from public.workspaces w
  join public.subscriptions s on s.workspace_id = w.id
  join public.plan_entitlements pe
    on pe.plan_version_id = s.plan_version_id
   and pe.feature_key = 'workspaces.max'
  where w.created_by = target_user_id;

  if plan_count > 0 then
    if unlimited then
      return null;
    end if;

    return coalesce(best, 1);
  end if;

  select
    case
      when pe.value is null or jsonb_typeof(pe.value) = 'null' then null
      when jsonb_typeof(pe.value) = 'number' then (pe.value)::integer
      else 1
    end
  into best
  from public.plans p
  join public.plan_versions pv
    on pv.plan_id = p.id
   and pv.lifecycle = 'PUBLISHED'
  join public.plan_entitlements pe
    on pe.plan_version_id = pv.id
   and pe.feature_key = 'workspaces.max'
  where p.key = 'FREE'
  order by pv.version desc
  limit 1;

  return coalesce(best, 1);
end;
$$;

-- Internal: called by create_workspace and the self-scoped read below.
revoke execute on function public.user_workspace_limit(uuid)
  from public, anon, authenticated;
grant execute on function public.user_workspace_limit(uuid) to service_role;

/** Self-scoped read, so a form can say how many workspaces are left. */
create or replace function public.workspace_creation_allowance()
returns table (
  max_workspaces integer,
  workspaces_used integer,
  can_create boolean
)
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  actor uuid := (select auth.uid());
  limit_count integer;
  used integer;
begin
  if actor is null then
    return query select 0, 0, false;
    return;
  end if;

  limit_count := public.user_workspace_limit(actor);

  select count(*) into used
  from public.workspaces w
  where w.created_by = actor;

  return query select limit_count, used, (limit_count is null or used < limit_count);
end;
$$;

revoke execute on function public.workspace_creation_allowance() from public, anon;
grant execute on function public.workspace_creation_allowance()
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Enforcement
-- ---------------------------------------------------------------------------
-- Same body as before, with the allowance checked before anything is written so
-- a refused creation leaves no partial onboarding behind.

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
  owned integer;
  limit_count integer;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  limit_count := public.user_workspace_limit(current_user_id);

  if limit_count is not null then
    select count(*) into owned
    from public.workspaces w
    where w.created_by = current_user_id;

    if owned >= limit_count then
      raise exception 'Your plan allows % workspace%. Upgrade to add more.',
        limit_count,
        case when limit_count = 1 then '' else 's' end
        using errcode = '22023';
    end if;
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
