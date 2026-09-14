-- Media storage: a size that can be measured without Supabase Storage.
--
-- Product images moved from the Supabase Storage bucket `product-images` to the
-- Cloudflare R2 bucket bound as `MEDIA_BUCKET`, which the application writes to
-- through POST /api/v1/media/upload. Two things in the database assumed the
-- objects lived in `storage.objects` and stop being true with them:
--
--   * the storage quota was summed from the bucket's object metadata, and
--   * the real size of an upload was read back with `image_object_bytes()`.
--
-- So the size becomes a column on the row that references the object - written by
-- `save_product()` from a measurement the application takes against R2 - and the
-- quota is summed from that column. The row is what a plan is charged for, which
-- is also what makes the number survive a bucket being emptied and rebuilt.
--
-- Nothing here removes the Supabase bucket: the objects have to reach R2 first.
-- `20260926000002_retire_product_images_bucket.sql` does the removal once they
-- have, and it is the half that cannot be undone.

-- ---------------------------------------------------------------------------
-- 1. The size of one stored object
-- ---------------------------------------------------------------------------
-- Defaulted to 0 so this can be added to a populated table, and filled
-- afterwards: every write through `save_product()` sets a measured value, and
-- `scripts/backfill-media-to-r2.ts` records the sizes of the objects that
-- predate it. Zero is therefore a legitimate value for a row whose object has
-- not been measured yet, which is why there is no `not valid` bound here - the
-- only thing worth rejecting is a negative size, which could only come from a
-- caller that is not measuring anything.
alter table public.product_images
  add column if not exists byte_size bigint not null default 0;

alter table public.product_images
  drop constraint if exists product_images_byte_size_check;

alter table public.product_images
  add constraint product_images_byte_size_check check (byte_size >= 0);

comment on column public.product_images.byte_size is
  'Size of the stored object in bytes, measured from the media bucket on save. Summed by workspace_storage_bytes() to enforce the plan''s storage.bytes entitlement.';

-- ---------------------------------------------------------------------------
-- 2. The storage quota, summed from recorded rows
-- ---------------------------------------------------------------------------
-- Replaces the definition in 20260914000002, which summed
-- `storage.objects.metadata->>'size'` for the Supabase bucket. The signature, the
-- SECURITY DEFINER, the empty search_path and the membership guard are unchanged,
-- so every caller is unaffected - as are the grants, since `create or replace`
-- keeps them.
--
-- A row is only counted while it exists: an object whose row was deleted (a
-- replaced image, a deleted product) no longer occupies a plan's allowance, which
-- is the behaviour the previous version had by way of the objects being deleted
-- alongside their rows.
--
-- Known residual: a workspace ADMIN who calls `save_product()` directly, rather
-- than through the product form, can understate `byte_size` and so understate
-- their own usage. It is their own plan's allowance and nothing crosses a tenant
-- boundary, and the same bypass already exists by uploading without ever saving -
-- a client that never calls this function is charged for nothing at all. Closing
-- it properly means measuring inside the write path, which needs the bucket to be
-- reachable from Postgres; that is not possible, so the size is measured by the
-- application and the honest path is the only one the UI can take.
create or replace function public.workspace_storage_bytes(target_workspace_id uuid)
returns bigint
language sql
security definer
set search_path = ''
stable
as $$
  select coalesce(sum(pi.byte_size), 0)
  from public.product_images pi
  where pi.workspace_id = target_workspace_id
    and public.is_workspace_member(target_workspace_id);
$$;

revoke execute on function public.workspace_storage_bytes(uuid) from public, anon;
grant execute on function public.workspace_storage_bytes(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The tenant path helper, without the storage extension
-- ---------------------------------------------------------------------------
-- `save_product` uses this to reject an image key belonging to another workspace.
-- It read `storage.foldername()`, part of Supabase Storage - a dependency that
-- made sense while the objects lived there, and is now only a way for the check to
-- fail over something unrelated to tenants.
--
-- Behaviour is identical. Keys are `{workspace_id}/{store_id}/{file}`, so the
-- first segment is the workspace, and a segment that is not a uuid returns null
-- (a denial) rather than raising inside the caller.
create or replace function public.storage_workspace_id(object_name text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
declare
  segment text;
begin
  segment := split_part(object_name, '/', 1);

  if segment is null or segment !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return null;
  end if;

  return segment::uuid;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. save_product records the measured size
-- ---------------------------------------------------------------------------
-- Replaces 20260914000002. The only change is `byte_size`: it is written from
-- `images_data` on insert and refreshed on the conflict update, so a re-save
-- converges a stale number on the measured one. The size arrives from the
-- application, which measures the object in R2 with a HEAD before calling this -
-- see `saveProduct` in lib/stores/actions.ts.
--
-- Everything else is deliberately unchanged: the same signature (so no caller has
-- to change and the grants survive), the same auth and ownership checks, the same
-- cross-tenant path rejection, and the same error codes, which the server action
-- turns into merchant-readable messages.
create or replace function public.save_product(
  target_workspace_id uuid,
  target_store_id uuid,
  product_data jsonb,
  variants_data jsonb default '[]'::jsonb,
  addons_data jsonb default '[]'::jsonb,
  images_data jsonb default '[]'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  store_currency text;
  v_product_id uuid;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized to edit products in this workspace'
      using errcode = '42501';
  end if;

  if coalesce(trim(product_data->>'title'), '') = '' then
    raise exception 'A product name is required' using errcode = '22023';
  end if;

  -- The store must belong to this workspace. Without this check a member of one
  -- workspace could write a product against another workspace's store id.
  select s.currency into store_currency
  from public.stores s
  where s.id = target_store_id
    and s.workspace_id = target_workspace_id;

  if store_currency is null then
    raise exception 'Unknown store' using errcode = 'P0010';
  end if;

  -- Object keys are `{workspace_id}/{store_id}/{uuid}.{ext}`, and
  -- storage_workspace_id() returns null for anything malformed, so this rejects
  -- both a foreign key and a key that is not a real object key.
  if exists (
    select 1
    from jsonb_array_elements(images_data) as t(item)
    where coalesce(item->>'storage_path', '') <> ''
      and public.storage_workspace_id(item->>'storage_path')
        is distinct from target_workspace_id
  ) then
    raise exception 'An image does not belong to this workspace'
      using errcode = '42501';
  end if;

  insert into public.products (
    workspace_id, store_id, title, description, summary, sku,
    price_minor, compare_at_price_minor, cost_per_item_minor, currency,
    availability, track_inventory, stock_quantity, low_stock_threshold,
    allow_backorder, requires_shipping, weight_grams, taxable,
    meta_title, meta_description, updated_by
  )
  values (
    target_workspace_id,
    target_store_id,
    trim(product_data->>'title'),
    nullif(product_data->>'description', ''),
    nullif(product_data->>'summary', ''),
    nullif(product_data->>'sku', ''),
    coalesce((product_data->>'price_minor')::integer, 0),
    nullif(product_data->>'compare_at_price_minor', '')::integer,
    nullif(product_data->>'cost_per_item_minor', '')::integer,
    store_currency,
    coalesce((product_data->>'availability')::public.product_availability, 'DRAFT'),
    coalesce((product_data->>'track_inventory')::boolean, false),
    coalesce((product_data->>'stock_quantity')::integer, 0),
    nullif(product_data->>'low_stock_threshold', '')::integer,
    coalesce((product_data->>'allow_backorder')::boolean, false),
    coalesce((product_data->>'requires_shipping')::boolean, true),
    nullif(product_data->>'weight_grams', '')::integer,
    coalesce((product_data->>'taxable')::boolean, true),
    nullif(product_data->>'meta_title', ''),
    nullif(product_data->>'meta_description', ''),
    current_user_id
  )
  on conflict (store_id) do update set
    title = excluded.title,
    description = excluded.description,
    summary = excluded.summary,
    sku = excluded.sku,
    price_minor = excluded.price_minor,
    compare_at_price_minor = excluded.compare_at_price_minor,
    cost_per_item_minor = excluded.cost_per_item_minor,
    availability = excluded.availability,
    track_inventory = excluded.track_inventory,
    stock_quantity = excluded.stock_quantity,
    low_stock_threshold = excluded.low_stock_threshold,
    allow_backorder = excluded.allow_backorder,
    requires_shipping = excluded.requires_shipping,
    weight_grams = excluded.weight_grams,
    taxable = excluded.taxable,
    meta_title = excluded.meta_title,
    meta_description = excluded.meta_description,
    updated_by = excluded.updated_by
  returning id into v_product_id;

  -- A key already attached to a sibling product in this workspace would be
  -- skipped by the scoped conflict clause below and the image would silently
  -- vanish from the save. Say so instead.
  if exists (
    select 1
    from public.product_images pi
    join jsonb_array_elements(images_data) as t(item)
      on t.item->>'storage_path' = pi.storage_path
    where pi.workspace_id = target_workspace_id
      and pi.product_id <> v_product_id
  ) then
    raise exception 'An image is already attached to another product'
      using errcode = '22023';
  end if;

  -- ---------------------------------------------------------------------
  -- Images
  -- ---------------------------------------------------------------------
  -- Array order is the display order, and the first image is the primary one.
  -- A single rule the UI can state plainly, and it removes any need to repair a
  -- payload that flags two images as primary.
  --
  -- `not exists` rather than `not in`: an empty payload has to delete everything,
  -- and a NULL in a `not in` list makes the whole predicate NULL, so rows would
  -- silently survive.
  delete from public.product_images
  where product_id = v_product_id
    and not exists (
      select 1
      from jsonb_array_elements(images_data) as t(item)
      where t.item->>'storage_path' = public.product_images.storage_path
    );

  -- Clear the primary flag before re-inserting: the partial unique index would
  -- reject a new primary while the old row still holds it.
  update public.product_images
  set is_primary = false
  where product_id = v_product_id
    and is_primary;

  insert into public.product_images (
    workspace_id, product_id, storage_path, alt_text, byte_size, position, is_primary
  )
  select
    target_workspace_id,
    v_product_id,
    item->>'storage_path',
    nullif(item->>'alt_text', ''),
    -- Floored at zero rather than trusted: a negative size would reduce the
    -- workspace's measured usage, and no real object has one.
    greatest(coalesce((item->>'byte_size')::bigint, 0), 0),
    (ordinality - 1)::integer,
    ordinality = 1
  from jsonb_array_elements(images_data) with ordinality as t(item, ordinality)
  where coalesce(item->>'storage_path', '') <> ''
  on conflict (storage_path) do update set
    alt_text = excluded.alt_text,
    byte_size = excluded.byte_size,
    position = excluded.position,
    is_primary = excluded.is_primary
  where public.product_images.product_id = excluded.product_id;

  -- ---------------------------------------------------------------------
  -- Variants
  -- ---------------------------------------------------------------------
  delete from public.product_variants
  where product_id = v_product_id
    and not exists (
      select 1
      from jsonb_array_elements(variants_data) as t(item)
      where trim(t.item->>'name') = public.product_variants.name
    );

  insert into public.product_variants (
    workspace_id, product_id, name, sku, price_minor,
    compare_at_price_minor, stock_quantity, is_active, position
  )
  select
    target_workspace_id,
    v_product_id,
    trim(item->>'name'),
    nullif(item->>'sku', ''),
    coalesce((item->>'price_minor')::integer, 0),
    nullif(item->>'compare_at_price_minor', '')::integer,
    coalesce((item->>'stock_quantity')::integer, 0),
    coalesce((item->>'is_active')::boolean, true),
    (ordinality - 1)::integer
  from jsonb_array_elements(variants_data) with ordinality as t(item, ordinality)
  where coalesce(trim(item->>'name'), '') <> ''
  on conflict (product_id, name) do update set
    sku = excluded.sku,
    price_minor = excluded.price_minor,
    compare_at_price_minor = excluded.compare_at_price_minor,
    stock_quantity = excluded.stock_quantity,
    is_active = excluded.is_active,
    position = excluded.position;

  -- ---------------------------------------------------------------------
  -- Add-ons
  -- ---------------------------------------------------------------------
  delete from public.product_addons
  where product_id = v_product_id
    and not exists (
      select 1
      from jsonb_array_elements(addons_data) as t(item)
      where trim(t.item->>'name') = public.product_addons.name
    );

  insert into public.product_addons (
    workspace_id, product_id, name, description, price_minor,
    max_quantity, is_optional, is_active, position
  )
  select
    target_workspace_id,
    v_product_id,
    trim(item->>'name'),
    nullif(item->>'description', ''),
    coalesce((item->>'price_minor')::integer, 0),
    greatest(coalesce((item->>'max_quantity')::integer, 1), 1),
    coalesce((item->>'is_optional')::boolean, true),
    coalesce((item->>'is_active')::boolean, true),
    (ordinality - 1)::integer
  from jsonb_array_elements(addons_data) with ordinality as t(item, ordinality)
  where coalesce(trim(item->>'name'), '') <> ''
  on conflict (product_id, name) do update set
    description = excluded.description,
    price_minor = excluded.price_minor,
    max_quantity = excluded.max_quantity,
    is_optional = excluded.is_optional,
    is_active = excluded.is_active,
    position = excluded.position;

  return v_product_id;
end;
$$;
