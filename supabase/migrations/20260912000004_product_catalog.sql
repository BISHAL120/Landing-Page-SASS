-- Full product catalogue: commerce fields, media, variants and add-ons.
--
-- A store still sells exactly one product (requirement 15.1), but that product
-- can have many images, many purchasable variants and optional add-ons. The
-- one-product rule lives on `products_one_per_store`; nothing here weakens it.

-- ---------------------------------------------------------------------------
-- Extend products
-- ---------------------------------------------------------------------------
-- Everything a real storefront needs before it can take money. All of it is
-- optional except the title and price, so a merchant can start with the basics
-- and fill the rest in later.

alter table public.products
  add column sku text,
  add column summary text,
  -- Cost is for the merchant's own margin reporting; never shown to shoppers.
  add column cost_per_item_minor integer,
  add column track_inventory boolean not null default false,
  add column stock_quantity integer not null default 0,
  -- Surfaced in the dashboard so a merchant can restock before selling out.
  add column low_stock_threshold integer,
  add column allow_backorder boolean not null default false,
  add column requires_shipping boolean not null default true,
  -- Grams, so international shipping rates stay integer arithmetic.
  add column weight_grams integer,
  add column taxable boolean not null default true,
  add column meta_title text,
  add column meta_description text,
  add column updated_by uuid references public.profiles (id) on delete set null;

alter table public.products
  add constraint products_cost_non_negative
    check (cost_per_item_minor is null or cost_per_item_minor >= 0),
  add constraint products_stock_non_negative
    check (stock_quantity >= 0),
  add constraint products_weight_non_negative
    check (weight_grams is null or weight_grams >= 0),
  add constraint products_low_stock_non_negative
    check (low_stock_threshold is null or low_stock_threshold >= 0),
  add constraint products_meta_title_length
    check (meta_title is null or length(meta_title) <= 70),
  add constraint products_meta_description_length
    check (meta_description is null or length(meta_description) <= 320);

-- ---------------------------------------------------------------------------
-- product_images
-- ---------------------------------------------------------------------------

create table public.product_images (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  -- Object path inside the product-images bucket, not a full URL: the bucket
  -- host differs per environment, so storing a URL would break on promotion.
  storage_path text not null,
  alt_text text,
  position integer not null default 0,
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),

  constraint product_images_unique_path unique (storage_path),
  constraint product_images_position_non_negative check (position >= 0),
  constraint product_images_alt_length
    check (alt_text is null or length(alt_text) <= 200)
);

create index product_images_product_idx
  on public.product_images (product_id, position);

-- Exactly one primary image per product. A partial unique index is what makes
-- that true under concurrency, rather than application code remembering to
-- unset the previous one.
create unique index product_images_one_primary
  on public.product_images (product_id)
  where is_primary;

-- ---------------------------------------------------------------------------
-- product_variants
-- ---------------------------------------------------------------------------
-- e.g. "Small / Black". Each carries its own price and stock, which is what
-- "different price for different stock" means in practice.

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  name text not null,
  sku text,
  price_minor integer not null,
  compare_at_price_minor integer,
  stock_quantity integer not null default 0,
  -- Set false to hide one variant without deleting its history.
  is_active boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint product_variants_price_non_negative check (price_minor >= 0),
  constraint product_variants_compare_price_non_negative
    check (compare_at_price_minor is null or compare_at_price_minor >= 0),
  constraint product_variants_stock_non_negative check (stock_quantity >= 0),
  constraint product_variants_name_required check (length(trim(name)) > 0),
  -- A variant name identifies the option, so two "Large" rows on one product
  -- would be ambiguous at checkout.
  constraint product_variants_unique_name unique (product_id, name)
);

create index product_variants_product_idx
  on public.product_variants (product_id, position);

create trigger product_variants_set_updated_at
  before update on public.product_variants
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- product_addons
-- ---------------------------------------------------------------------------
-- Optional extras offered alongside the product, e.g. gift wrapping. Always
-- optional to the shopper; `is_optional` records the merchant's intent so a
-- future required-add-on flow does not need a migration.

create table public.product_addons (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  name text not null,
  description text,
  price_minor integer not null default 0,
  -- How many of this add-on a shopper may attach to one order.
  max_quantity integer not null default 1,
  is_optional boolean not null default true,
  is_active boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint product_addons_price_non_negative check (price_minor >= 0),
  constraint product_addons_max_quantity_positive check (max_quantity > 0),
  constraint product_addons_name_required check (length(trim(name)) > 0),
  constraint product_addons_unique_name unique (product_id, name)
);

create index product_addons_product_idx
  on public.product_addons (product_id, position);

create trigger product_addons_set_updated_at
  before update on public.product_addons
  for each row
  execute function public.set_updated_at();
