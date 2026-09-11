-- Row Level Security and privileges for stores and their related tables.

alter table public.stores enable row level security;
alter table public.store_settings enable row level security;
alter table public.products enable row level security;
alter table public.domains enable row level security;

-- ---------------------------------------------------------------------------
-- stores
-- ---------------------------------------------------------------------------
-- Members read their workspace's stores. Writes are split by role: creating and
-- configuring a store requires store.manage, which ADMIN and OWNER hold but
-- STAFF does not (see lib/permissions.ts).

create policy "stores_select_member"
  on public.stores
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- Insert goes through public.create_store(), which also reserves the plan's
-- store quota. Allowing a direct insert would let a client create a store
-- without consuming a slot, which is exactly the limit the plan sells.
create policy "stores_update_admin"
  on public.stores
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'))
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "stores_delete_admin"
  on public.stores
  for delete
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'));

-- ---------------------------------------------------------------------------
-- store_settings
-- ---------------------------------------------------------------------------

create policy "store_settings_select_member"
  on public.store_settings
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "store_settings_update_admin"
  on public.store_settings
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'))
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

-- ---------------------------------------------------------------------------
-- products
-- ---------------------------------------------------------------------------

create policy "products_select_member"
  on public.products
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "products_insert_admin"
  on public.products
  for insert
  to authenticated
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "products_update_admin"
  on public.products
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'))
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "products_delete_admin"
  on public.products
  for delete
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'));

-- ---------------------------------------------------------------------------
-- domains
-- ---------------------------------------------------------------------------
-- The public storefront resolves hostnames through server code holding the
-- service role, so no policy grants anonymous read here. A visitor never needs
-- to query the registry directly.

create policy "domains_select_member"
  on public.domains
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "domains_insert_admin"
  on public.domains
  for insert
  to authenticated
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "domains_update_admin"
  on public.domains
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'))
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "domains_delete_admin"
  on public.domains
  for delete
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'));

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
-- Supabase grants ALL on new public tables by default, so revoke first and
-- grant back narrowly. Order matters: a later column grant cannot restrict an
-- existing table-wide grant.

revoke all on table public.stores from anon, authenticated;
revoke all on table public.store_settings from anon, authenticated;
revoke all on table public.products from anon, authenticated;
revoke all on table public.domains from anon, authenticated;

-- No INSERT on stores: creation is `create_store()` only, so the plan limit is
-- always consumed.
grant select, update, delete on table public.stores to authenticated;

grant select, update on table public.store_settings to authenticated;

grant select, insert, update, delete on table public.products to authenticated;

grant select, insert, update, delete on table public.domains to authenticated;
