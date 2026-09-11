-- Storage bucket for product images.
--
-- Why Supabase Storage rather than R2: R2 is the plan's eventual home for
-- merchant media, but it requires a Cloudflare account and bindings that do not
-- exist yet, and Supabase Storage is already provisioned, already
-- workspace-scoped through RLS, and already where the database lives. Moving to
-- R2 later means changing this bucket and the upload action, not the schema.
--
-- The bucket is public-read: a product image on a live storefront has to be
-- fetchable by any shopper and cacheable at the edge. Writes are restricted to
-- workspace admins by the policies below.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-images',
  'product-images',
  true,
  -- The ceiling across all plans. The per-plan limit (media.max_file_bytes) is
  -- enforced when the signed upload URL is issued, because the browser uploads
  -- straight to storage and would otherwise bypass it.
  52428800,
  array['image/png', 'image/jpeg', 'image/webp', 'image/avif']
)
on conflict (id) do nothing;

-- Extracts the workspace id from the first path segment of an object name.
--
-- Object paths are `{workspace_id}/{store_id}/{uuid}.{ext}`, so the workspace is
-- the tenant boundary for anything in this bucket. Returns null rather than
-- raising when the segment is not a uuid, so a malformed path denies access
-- instead of failing the whole query inside a policy.
create or replace function public.storage_workspace_id(object_name text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
declare
  segment text;
begin
  segment := (storage.foldername(object_name))[1];

  if segment is null or segment !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return null;
  end if;

  return segment::uuid;
end;
$$;

revoke execute on function public.storage_workspace_id(text) from public, anon;
grant execute on function public.storage_workspace_id(text) to authenticated;

-- Read: any member of the owning workspace.
--
-- Anonymous shoppers do not need this policy - the bucket is public, so their
-- requests go through the public object endpoint instead of an authenticated
-- query.
create policy "product_images_read_member"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'product-images'
    and public.is_workspace_member(public.storage_workspace_id(name), 'STAFF')
  );

-- Write: admins of the owning workspace only, matching the store.manage
-- permission the product form already requires.
create policy "product_images_insert_admin"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'product-images'
    and public.is_workspace_member(public.storage_workspace_id(name), 'ADMIN')
  );

create policy "product_images_update_admin"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'product-images'
    and public.is_workspace_member(public.storage_workspace_id(name), 'ADMIN')
  )
  with check (
    bucket_id = 'product-images'
    and public.is_workspace_member(public.storage_workspace_id(name), 'ADMIN')
  );

create policy "product_images_delete_admin"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'product-images'
    and public.is_workspace_member(public.storage_workspace_id(name), 'ADMIN')
  );
