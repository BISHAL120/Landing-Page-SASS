-- Data hardening.
--
-- Fixes integrity problems in the write paths: a cross-tenant write through the
-- product image upsert, a publish gate that validated a different document than
-- the one published, an optional optimistic-concurrency check, storage quota
-- that was never measured, and a few unbounded text columns.

-- ---------------------------------------------------------------------------
-- 1. save_product: images must belong to the caller's workspace
-- ---------------------------------------------------------------------------
-- Replaces 20260912000007_save_product.sql.
--
-- `storage_path` arrives from the client, is globally unique, and the ON
-- CONFLICT branch runs as the function owner (so RLS does not stop it). Without
-- a check, a workspace ADMIN could pass another tenant's published path — paths
-- are public via the storefront resolver — and rewrite that tenant's row.
--
-- Two checks are added: every path must resolve to this workspace, and no path
-- may already belong to a different product. The conflict update is scoped to
-- this product as a second line of defence. Everything else is unchanged.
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

  -- Object paths are `{workspace_id}/{store_id}/{uuid}.{ext}`, and
  -- storage_workspace_id() returns null for anything malformed, so this rejects
  -- both a foreign path and a path that is not a real object key.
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

  -- A path already attached to a sibling product in this workspace would be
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

revoke execute on function public.save_product(uuid, uuid, jsonb, jsonb, jsonb, jsonb)
  from public, anon;
grant execute on function public.save_product(uuid, uuid, jsonb, jsonb, jsonb, jsonb)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Partial saves are no longer allowed to skip the concurrency check
-- ---------------------------------------------------------------------------
-- Replaces 20260913000002_page_functions.sql.
--
-- `expected_revision is not null and ...` made passing null an opt-out of
-- optimistic concurrency, which overwrote whatever the other session had saved.
-- Omitting the revision is now a conflict like any other.
create or replace function public.save_page_draft(
  target_workspace_id uuid,
  target_store_id uuid,
  page_document jsonb,
  expected_revision integer,
  document_schema_version integer default 1
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  target_page_id uuid;
  current_revision integer;
  new_revision integer;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized to edit this page' using errcode = '42501';
  end if;

  if page_document is null or jsonb_typeof(page_document) <> 'object' then
    raise exception 'The page document must be an object' using errcode = '22023';
  end if;

  if jsonb_typeof(page_document -> 'sections') <> 'array' then
    raise exception 'The page document must have a sections array'
      using errcode = '22023';
  end if;

  if jsonb_array_length(page_document -> 'sections') > 100 then
    raise exception 'A page can hold at most 100 sections' using errcode = '22023';
  end if;

  select p.id into target_page_id
  from public.pages p
  where p.store_id = target_store_id
    and p.workspace_id = target_workspace_id
    and p.key = 'main';

  if target_page_id is null then
    raise exception 'No page exists for this store' using errcode = '22023';
  end if;

  -- Lock the draft before reading its revision, so two concurrent saves cannot
  -- both read the same value and both conclude they are up to date.
  select d.revision into current_revision
  from public.page_drafts d
  where d.page_id = target_page_id
  for update;

  if current_revision is null then
    -- A page with no draft yet. Only a client that knows the page is empty
    -- (revision 0 or null) may create it.
    if expected_revision is not null and expected_revision <> 0 then
      raise exception 'The page changed elsewhere. Reload before saving.'
        using errcode = 'P0011';
    end if;

    insert into public.page_drafts (
      workspace_id, store_id, page_id, document, schema_version, revision, updated_by
    )
    values (
      target_workspace_id,
      target_store_id,
      target_page_id,
      page_document,
      greatest(coalesce(document_schema_version, 1), 1),
      1,
      current_user_id
    )
    returning revision into new_revision;

    return new_revision;
  end if;

  -- `is distinct from` rather than `<>`: a null revision is a client that did
  -- not state what it was editing, which is exactly the case that must not win.
  if expected_revision is distinct from current_revision then
    raise exception 'The page changed elsewhere (expected revision %, current %)',
      expected_revision, current_revision
      using errcode = 'P0011',
            hint = 'Reload the page to get the latest revision.';
  end if;

  new_revision := current_revision + 1;

  update public.page_drafts
  set document = page_document,
      schema_version = greatest(coalesce(document_schema_version, 1), 1),
      revision = new_revision,
      updated_by = current_user_id
  where page_id = target_page_id;

  return new_revision;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. publish_page publishes the revision the caller validated
-- ---------------------------------------------------------------------------
-- Replaces 20260913000002_page_functions.sql.
--
-- The application validates the draft's document in TypeScript (the registry
-- aware check cannot live in SQL), but the old signature had no way to state
-- which revision it had validated: publishing read whatever the draft held at
-- that moment. A save landing in between — or a caller passing a decoy document
-- to the validator — could publish content that was never checked.
--
-- Passing the expected revision makes validation and publication refer to the
-- same row, and a concurrent edit becomes a conflict instead of a silent
-- publish of unvalidated content. The parameter has no default on purpose:
-- there is no "skip the check" mode.
drop function if exists public.publish_page(uuid, uuid);

create or replace function public.publish_page(
  target_workspace_id uuid,
  target_store_id uuid,
  expected_revision integer
)
returns public.publications
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  target_page_id uuid;
  -- Scalar rather than a record: a record variable that matches no row cannot be
  -- inspected without raising, and "no draft" is an ordinary case here.
  draft_document jsonb;
  draft_schema_version integer;
  draft_revision integer;
  document_hash text;
  existing_revision_id uuid;
  created_revision_id uuid;
  next_sequence integer;
  created public.publications;
  store_status public.store_status;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized to publish this store' using errcode = '42501';
  end if;

  select p.id into target_page_id
  from public.pages p
  where p.store_id = target_store_id
    and p.workspace_id = target_workspace_id
    and p.key = 'main';

  if target_page_id is null then
    raise exception 'No page exists for this store' using errcode = '22023';
  end if;

  select d.document, d.schema_version, d.revision
  into draft_document, draft_schema_version, draft_revision
  from public.page_drafts d
  where d.page_id = target_page_id;

  if draft_document is null then
    raise exception 'This page has no draft to publish' using errcode = '22023';
  end if;

  -- The revision the caller validated must still be the stored one.
  if expected_revision is distinct from draft_revision then
    raise exception 'The page changed elsewhere (expected revision %, current %)',
      expected_revision, draft_revision
      using errcode = 'P0011',
            hint = 'Reload the page to get the latest revision.';
  end if;

  -- Structural floor only. Whether the sections are real is a TypeScript
  -- question answered before the call.
  if jsonb_array_length(draft_document -> 'sections') = 0 then
    raise exception 'Add at least one section before publishing'
      using errcode = '22023';
  end if;

  document_hash := md5(draft_document::text);

  -- Publishing an unchanged draft should not create a second identical
  -- revision or churn the public cache. If the live publication already holds
  -- this exact content, leave everything as it is.
  select rev.id into existing_revision_id
  from public.publications pub
  join public.page_revisions rev on rev.id = pub.revision_id
  where pub.page_id = target_page_id
    and pub.retired_at is null
    and rev.content_hash = document_hash;

  if existing_revision_id is not null then
    select * into created
    from public.publications pub
    where pub.page_id = target_page_id
      and pub.retired_at is null
    limit 1;

    return created;
  end if;

  insert into public.page_revisions (
    workspace_id, store_id, page_id, document, schema_version, content_hash,
    source_draft_revision, created_by
  )
  values (
    target_workspace_id, target_store_id, target_page_id, draft_document,
    draft_schema_version, document_hash, draft_revision, current_user_id
  )
  returning id into created_revision_id;

  select coalesce(max(pub.sequence), 0) + 1 into next_sequence
  from public.publications pub
  where pub.page_id = target_page_id;

  -- Retire first: the partial unique index allows only one live publication
  -- per page, so the insert below would fail in the other order.
  update public.publications
  set retired_at = now()
  where page_id = target_page_id
    and retired_at is null;

  insert into public.publications (
    workspace_id, store_id, page_id, revision_id, sequence, kind, published_by
  )
  values (
    target_workspace_id, target_store_id, target_page_id, created_revision_id,
    next_sequence, 'PUBLISH', current_user_id
  )
  returning * into created;

  update public.pages
  set current_publication_id = created.id
  where id = target_page_id;

  -- A platform suspension outranks a merchant publishing. Without this check,
  -- publishing would quietly lift a suspension an operator applied.
  select s.status into store_status from public.stores s where s.id = target_store_id;

  if store_status in ('DRAFT', 'UNPUBLISHED') then
    update public.stores set status = 'PUBLISHED' where id = target_store_id;
  end if;

  return created;
end;
$$;

revoke execute on function public.publish_page(uuid, uuid, integer) from public, anon;
grant execute on function public.publish_page(uuid, uuid, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. A suspended workspace stops serving its storefronts
-- ---------------------------------------------------------------------------
-- `is_workspace_member` now blocks member access, but the public resolver runs
-- as the owner and never consults membership — so without this join a suspended
-- workspace would keep serving every published page.
create or replace function public.resolve_storefront(request_hostname text)
returns table (
  store_id uuid,
  workspace_id uuid,
  store_name text,
  store_subdomain text,
  store_currency text,
  canonical_hostname text,
  publication_id uuid,
  document jsonb,
  schema_version integer,
  settings jsonb,
  product jsonb,
  images jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    s.id as store_id,
    s.workspace_id,
    s.name as store_name,
    s.subdomain as store_subdomain,
    s.currency as store_currency,
    (
      select cd.hostname
      from public.domains cd
      where cd.store_id = s.id
        and cd.is_canonical
        and cd.status = 'ACTIVE'
      limit 1
    ) as canonical_hostname,
    pub.id as publication_id,
    rev.document,
    rev.schema_version,
    jsonb_build_object(
      'tagline', st.tagline,
      'description', st.description,
      'contactEmail', st.contact_email,
      'supportUrl', st.support_url,
      'seoTitle', st.seo_title,
      'seoDescription', st.seo_description
    ) as settings,
    case
      when pr.id is null then null
      else jsonb_build_object(
        'id', pr.id,
        'title', pr.title,
        'summary', pr.summary,
        'description', pr.description,
        'priceMinor', pr.price_minor,
        'compareAtPriceMinor', pr.compare_at_price_minor,
        'currency', pr.currency,
        'availability', pr.availability
      )
    end as product,
    coalesce(
      (
        select jsonb_agg(
                 jsonb_build_object(
                   'storagePath', pi.storage_path,
                   'altText', pi.alt_text,
                   'isPrimary', pi.is_primary
                 )
                 order by pi.is_primary desc, pi.position asc
               )
        from public.product_images pi
        where pi.product_id = pr.id
      ),
      '[]'::jsonb
    ) as images
  from public.domains d
  join public.stores s on s.id = d.store_id
  join public.workspaces w on w.id = s.workspace_id
  join public.pages pg on pg.store_id = s.id and pg.key = 'main'
  join public.publications pub
    on pub.id = pg.current_publication_id
   and pub.retired_at is null
  join public.page_revisions rev on rev.id = pub.revision_id
  left join public.store_settings st on st.store_id = s.id
  left join public.products pr on pr.store_id = s.id
  where d.hostname = lower(trim(request_hostname))
    and d.status = 'ACTIVE'
    and s.status = 'PUBLISHED'
    and w.status = 'ACTIVE'
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- 5. Deleting a store returns its slot
-- ---------------------------------------------------------------------------
-- `stores.max` is a gauge (how many stores exist now) that was metered as a
-- counter (how many were ever created): `used` only ever increased, so a
-- workspace that deleted its only store could never create another one.
create or replace function public.release_store_usage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.usage_counters
  set used = greatest(used - 1, 0)
  where workspace_id = old.workspace_id
    and resource_key = 'stores.max'
    and period_start <= now()
    and period_end > now();

  return old;
end;
$$;

drop trigger if exists stores_release_usage on public.stores;

create trigger stores_release_usage
  after delete on public.stores
  for each row
  execute function public.release_store_usage();

revoke execute on function public.release_store_usage() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Storage quota that can actually be measured
-- ---------------------------------------------------------------------------
-- `storage.bytes` was a seeded entitlement with no accounting behind it, and
-- the per-plan per-file limit was checked against a number the browser
-- supplied. These two readers let the server measure what is really stored.
create or replace function public.workspace_storage_bytes(target_workspace_id uuid)
returns bigint
language sql
security definer
set search_path = ''
stable
as $$
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0)
  from storage.objects o
  where o.bucket_id = 'product-images'
    and public.storage_workspace_id(o.name) = target_workspace_id
    and public.is_workspace_member(target_workspace_id);
$$;

create or replace function public.image_object_bytes(
  target_workspace_id uuid,
  object_paths text[]
)
returns table (object_path text, bytes bigint)
language sql
security definer
set search_path = ''
stable
as $$
  select o.name, coalesce((o.metadata ->> 'size')::bigint, 0)
  from storage.objects o
  where o.bucket_id = 'product-images'
    and o.name = any (object_paths)
    and public.storage_workspace_id(o.name) = target_workspace_id
    and public.is_workspace_member(target_workspace_id);
$$;

revoke execute on function public.workspace_storage_bytes(uuid) from public, anon;
grant execute on function public.workspace_storage_bytes(uuid) to authenticated;

revoke execute on function public.image_object_bytes(uuid, text[]) from public, anon;
grant execute on function public.image_object_bytes(uuid, text[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Text bounds for columns that had none
-- ---------------------------------------------------------------------------
-- Backstops, not the primary validation: they are deliberately looser than the
-- zod schemas so a legitimate save is never rejected by a mismatch, while a
-- scripted client still cannot store unbounded rows. NOT VALID so existing rows
-- are not re-checked; new writes are.
alter table public.products
  add constraint products_text_bounds check (
    length(title) <= 200
    and (description is null or length(description) <= 20000)
    and (summary is null or length(summary) <= 1000)
    and (sku is null or length(sku) <= 100)
    and (meta_title is null or length(meta_title) <= 200)
    and (meta_description is null or length(meta_description) <= 1000)
  )
  not valid;

alter table public.store_settings
  add constraint store_settings_text_bounds check (
    (tagline is null or length(tagline) <= 300)
    and (description is null or length(description) <= 20000)
    and (seo_title is null or length(seo_title) <= 200)
    and (seo_description is null or length(seo_description) <= 1000)
    and (support_url is null or length(support_url) <= 500)
    and (contact_email is null or length(contact_email) <= 320)
  )
  not valid;

alter table public.product_variants
  add constraint product_variants_text_bounds check (
    length(name) <= 120
    and (sku is null or length(sku) <= 100)
  )
  not valid;

alter table public.product_addons
  add constraint product_addons_text_bounds check (
    length(name) <= 120
    and (description is null or length(description) <= 2000)
  )
  not valid;
