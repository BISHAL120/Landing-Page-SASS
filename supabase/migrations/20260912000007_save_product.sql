-- Saves the whole product in one transaction.
--
-- The form edits the product, its images, its variants and its add-ons together,
-- and a partial save would leave the merchant looking at a product that does not
-- match what they submitted. Doing it in one function also means the "replace the
-- child rows" pattern cannot interleave with a concurrent edit.
--
-- Child rows are reconciled rather than blindly replaced: rows in the payload are
-- upserted, and rows for this product that are absent from the payload are
-- deleted. That keeps ids stable across saves, which matters once orders
-- reference a variant.
--
-- Validation of shape happens in TypeScript (zod) before this is called. What is
-- enforced here is integrity: ownership, and the constraints that must hold
-- regardless of which code path reached the database.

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
    workspace_id, product_id, storage_path, alt_text, position, is_primary
  )
  select
    target_workspace_id,
    v_product_id,
    item->>'storage_path',
    nullif(item->>'alt_text', ''),
    (ordinality - 1)::integer,
    ordinality = 1
  from jsonb_array_elements(images_data) with ordinality as t(item, ordinality)
  where coalesce(item->>'storage_path', '') <> ''
  on conflict (storage_path) do update set
    alt_text = excluded.alt_text,
    position = excluded.position,
    is_primary = excluded.is_primary;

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

revoke execute on function public.save_product(uuid, uuid, jsonb, jsonb, jsonb, jsonb)
  from public, anon;
grant execute on function public.save_product(uuid, uuid, jsonb, jsonb, jsonb, jsonb)
  to authenticated;
