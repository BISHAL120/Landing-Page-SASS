-- Row Level Security and privileges for plans, entitlements and usage.

alter table public.plans enable row level security;
alter table public.plan_versions enable row level security;
alter table public.plan_prices enable row level security;
alter table public.feature_definitions enable row level security;
alter table public.plan_entitlements enable row level security;
alter table public.subscriptions enable row level security;
alter table public.entitlement_grants enable row level security;
alter table public.usage_periods enable row level security;
alter table public.usage_counters enable row level security;
alter table public.usage_reservations enable row level security;
alter table public.tenant_databases enable row level security;

-- ---------------------------------------------------------------------------
-- Public catalogue
-- ---------------------------------------------------------------------------
-- Plan names, prices and the feature matrix are marketing information: the
-- public pricing page renders them before anybody has an account.

create policy "plans_select_published"
  on public.plans
  for select
  to anon, authenticated
  using (lifecycle = 'PUBLISHED');

create policy "plan_versions_select_published"
  on public.plan_versions
  for select
  to anon, authenticated
  using (lifecycle = 'PUBLISHED');

create policy "plan_prices_select_active"
  on public.plan_prices
  for select
  to anon, authenticated
  using (active);

create policy "feature_definitions_select_all"
  on public.feature_definitions
  for select
  to anon, authenticated
  using (true);

create policy "plan_entitlements_select_all"
  on public.plan_entitlements
  for select
  to anon, authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- Workspace-scoped records
-- ---------------------------------------------------------------------------
-- Members may read their own workspace's billing and usage state. Nothing here
-- is writable from a client: subscriptions and grants change only through
-- server code and the SECURITY DEFINER functions in migration 0003, which is
-- what keeps "who can raise my limit" answerable.

create policy "subscriptions_select_member"
  on public.subscriptions
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "entitlement_grants_select_member"
  on public.entitlement_grants
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "usage_periods_select_member"
  on public.usage_periods
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "usage_counters_select_member"
  on public.usage_counters
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "usage_reservations_select_member"
  on public.usage_reservations
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- tenant_databases
-- ---------------------------------------------------------------------------
-- RLS is enabled with no policies, so every client is denied. Connection
-- references are operational secrets and must never reach a browser; routing
-- goes through server code holding the service role, and super-admin reads
-- will go through an audited service in a later phase.

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
-- Supabase grants ALL on new public tables by default, so each table is
-- revoked first and then granted back narrowly. Order matters: a later column
-- grant cannot restrict an existing table-wide grant.

revoke all on table public.plans from anon, authenticated;
revoke all on table public.plan_versions from anon, authenticated;
revoke all on table public.plan_prices from anon, authenticated;
revoke all on table public.feature_definitions from anon, authenticated;
revoke all on table public.plan_entitlements from anon, authenticated;
revoke all on table public.subscriptions from anon, authenticated;
revoke all on table public.entitlement_grants from anon, authenticated;
revoke all on table public.usage_periods from anon, authenticated;
revoke all on table public.usage_counters from anon, authenticated;
revoke all on table public.usage_reservations from anon, authenticated;
revoke all on table public.tenant_databases from anon, authenticated;

grant select on table public.plans to anon, authenticated;
grant select on table public.plan_versions to anon, authenticated;
grant select on table public.plan_prices to anon, authenticated;
grant select on table public.feature_definitions to anon, authenticated;
grant select on table public.plan_entitlements to anon, authenticated;

-- Read-only for members. No insert/update/delete anywhere below.
grant select on table public.subscriptions to authenticated;
grant select on table public.entitlement_grants to authenticated;
grant select on table public.usage_periods to authenticated;
grant select on table public.usage_counters to authenticated;
grant select on table public.usage_reservations to authenticated;

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------

revoke execute on function public.active_plan_version_id(uuid) from public, anon, authenticated;
grant execute on function public.active_plan_version_id(uuid) to authenticated;

revoke execute on function public.get_entitlement(uuid, text) from public, anon;
grant execute on function public.get_entitlement(uuid, text) to authenticated;

revoke execute on function public.can_use_feature(uuid, text) from public, anon;
grant execute on function public.can_use_feature(uuid, text) to authenticated;

revoke execute on function public.get_limit(uuid, text) from public, anon;
grant execute on function public.get_limit(uuid, text) to authenticated;

revoke execute on function public.get_usage(uuid, text) from public, anon;
grant execute on function public.get_usage(uuid, text) to authenticated;

-- This one is intentionally public: the signup form checks slug availability
-- before the visitor has an account.
revoke execute on function public.workspace_slug_available(text) from public;
grant execute on function public.workspace_slug_available(text) to anon, authenticated;

-- Internal helpers. `public` is revoked explicitly because PostgreSQL grants
-- EXECUTE to PUBLIC by default, which would expose them to anon.
revoke execute on function public.assert_usage_access(uuid) from public, anon, authenticated;
revoke execute on function public.initialize_workspace_entitlements(uuid, text) from public, anon, authenticated;

revoke execute on function public.reserve_usage(uuid, text, integer, text) from public, anon;
grant execute on function public.reserve_usage(uuid, text, integer, text) to authenticated;

revoke execute on function public.commit_usage(uuid, text) from public, anon;
grant execute on function public.commit_usage(uuid, text) to authenticated;

revoke execute on function public.release_usage(uuid) from public, anon;
grant execute on function public.release_usage(uuid) to authenticated;
