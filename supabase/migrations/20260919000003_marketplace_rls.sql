-- Row Level Security and privileges for the marketplace.
--
-- The catalogue is platform-owned marketing metadata: readable, not writable.
-- Ownership and installations are tenant records: readable by the workspace,
-- writable only through the SECURITY DEFINER functions in the previous
-- migration. No table here grants a client an INSERT, UPDATE or DELETE, which is
-- what makes "who owns this" answerable — a browser cannot assert it, and a
-- merchant cannot grant themselves a premium section.

alter table public.marketplace_items enable row level security;
alter table public.marketplace_variants enable row level security;
alter table public.marketplace_prices enable row level security;
alter table public.workspace_library_items enable row level security;
alter table public.section_installations enable row level security;

-- ---------------------------------------------------------------------------
-- Catalogue
-- ---------------------------------------------------------------------------
-- PUBLISHED and RETIRED are both readable, and the distinction is deliberate:
-- a retired variant must stay resolvable so an existing owner's library row and
-- a page that still uses it can be displayed and explained. `DRAFT` stays
-- hidden — that is the "merged but not commercially published yet" state.
--
-- Whether a variant may be *installed* is not decided by these policies. That is
-- can_install_sections(), which also accounts for ownership and the plan.

create policy "marketplace_items_select_readable"
  on public.marketplace_items
  for select
  to anon, authenticated
  using (lifecycle in ('PUBLISHED', 'RETIRED'));

create policy "marketplace_variants_select_readable"
  on public.marketplace_variants
  for select
  to anon, authenticated
  using (lifecycle in ('PUBLISHED', 'RETIRED'));

-- Only the price in force is public. Inactive rows are commercial history —
-- what a section used to cost is nobody's business but the platform's, and the
-- operator panel reads it through the service role.
create policy "marketplace_prices_select_current"
  on public.marketplace_prices
  for select
  to anon, authenticated
  using (active and active_to is null);

-- ---------------------------------------------------------------------------
-- Workspace records
-- ---------------------------------------------------------------------------

create policy "workspace_library_items_select_member"
  on public.workspace_library_items
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "section_installations_select_member"
  on public.section_installations
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- Table privileges
-- ---------------------------------------------------------------------------
-- Supabase grants ALL on new public tables by default, so revoke first and grant
-- back narrowly. Order matters: a later narrow grant cannot restrict an existing
-- table-wide one.

revoke all on table public.marketplace_items from anon, authenticated;
revoke all on table public.marketplace_variants from anon, authenticated;
revoke all on table public.marketplace_prices from anon, authenticated;
revoke all on table public.workspace_library_items from anon, authenticated;
revoke all on table public.section_installations from anon, authenticated;

grant select on table public.marketplace_items to anon, authenticated;
grant select on table public.marketplace_variants to anon, authenticated;
grant select on table public.marketplace_prices to anon, authenticated;

-- Read-only for members. Every write is an RPC.
grant select on table public.workspace_library_items to authenticated;
grant select on table public.section_installations to authenticated;

-- `service_role` is granted explicitly rather than inherited. The bulk grant in
-- 20260914000001_access_hardening covered only the tables that existed at the
-- time, so every table created since states its own — operator tooling reads
-- these through the service role, and the suites clean up through it.
grant all on table public.marketplace_items to service_role;
grant all on table public.marketplace_variants to service_role;
grant all on table public.marketplace_prices to service_role;
grant all on table public.workspace_library_items to service_role;
grant all on table public.section_installations to service_role;

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------
-- `public` is revoked explicitly because PostgreSQL grants EXECUTE to PUBLIC by
-- default, which would expose every one of these to anon.

revoke execute on function public.can_install_sections(uuid, text[]) from public, anon;
grant execute on function public.can_install_sections(uuid, text[]) to authenticated, service_role;

revoke execute on function public.can_install_section(uuid, uuid) from public, anon;
grant execute on function public.can_install_section(uuid, uuid) to authenticated, service_role;

revoke execute on function public.workspace_marketplace_allowance(uuid) from public, anon;
grant execute on function public.workspace_marketplace_allowance(uuid) to authenticated, service_role;

-- Granted to `authenticated` only. The function authorizes with
-- is_workspace_member(..., 'ADMIN'), which reads auth.uid(); the service role has
-- none, so a grant to it would be a permission that never works.
revoke execute on function public.sync_section_installations(uuid, uuid, text[], text[]) from public, anon;
grant execute on function public.sync_section_installations(uuid, uuid, text[], text[]) to authenticated;

revoke execute on function public.admin_sync_marketplace_catalog(jsonb) from public, anon;
grant execute on function public.admin_sync_marketplace_catalog(jsonb) to authenticated, service_role;

revoke execute on function public.admin_save_marketplace_variant(uuid, text, text, text, integer) from public, anon;
grant execute on function public.admin_save_marketplace_variant(uuid, text, text, text, integer) to authenticated, service_role;

revoke execute on function public.admin_grant_marketplace_variant(uuid, uuid, text) from public, anon;
grant execute on function public.admin_grant_marketplace_variant(uuid, uuid, text) to authenticated, service_role;

revoke execute on function public.admin_revoke_marketplace_variant(uuid, uuid, text) from public, anon;
grant execute on function public.admin_revoke_marketplace_variant(uuid, uuid, text) to authenticated, service_role;
