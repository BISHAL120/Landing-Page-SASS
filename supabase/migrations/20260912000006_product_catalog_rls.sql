-- Row Level Security and privileges for the product catalogue tables.
--
-- Same shape as `products` in migration 20260912000003: members read, admins
-- write. These tables are never written directly by the browser - they are
-- replaced through `save_product()` - but the policies still have to exist,
-- because a table with RLS enabled and no policy denies everything including
-- the owner.

alter table public.product_images enable row level security;
alter table public.product_variants enable row level security;
alter table public.product_addons enable row level security;

create policy "product_images_select_member"
  on public.product_images
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "product_images_insert_admin"
  on public.product_images
  for insert
  to authenticated
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "product_images_update_admin"
  on public.product_images
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'))
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "product_images_delete_admin"
  on public.product_images
  for delete
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "product_variants_select_member"
  on public.product_variants
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "product_variants_insert_admin"
  on public.product_variants
  for insert
  to authenticated
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "product_variants_update_admin"
  on public.product_variants
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'))
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "product_variants_delete_admin"
  on public.product_variants
  for delete
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "product_addons_select_member"
  on public.product_addons
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "product_addons_insert_admin"
  on public.product_addons
  for insert
  to authenticated
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "product_addons_update_admin"
  on public.product_addons
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'))
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

create policy "product_addons_delete_admin"
  on public.product_addons
  for delete
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'));

-- Privileges. Supabase grants ALL on new public tables by default, so revoke
-- first and grant back narrowly; a later column grant cannot restrict an
-- existing table-wide grant.

revoke all on table public.product_images from anon, authenticated;
revoke all on table public.product_variants from anon, authenticated;
revoke all on table public.product_addons from anon, authenticated;

-- No INSERT/UPDATE/DELETE for clients: these rows are only ever written by
-- `save_product()`, which runs as the function owner and validates ownership
-- first. Read is enough for the dashboard.
grant select on table public.product_images to authenticated;
grant select on table public.product_variants to authenticated;
grant select on table public.product_addons to authenticated;
