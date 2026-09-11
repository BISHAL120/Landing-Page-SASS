-- Stores, their settings, their single product, and their domain mappings.
--
-- Requirement 11.1: a store is a focused single-product landing page. Everything
-- here is tenant-owned, so every table carries workspace_id and every query is
-- scoped by it.

create type public.store_status as enum (
  'DRAFT',
  'PUBLISHED',
  'UNPUBLISHED',
  'SUSPENDED'
);

create type public.domain_type as enum ('SUBDOMAIN', 'CUSTOM');

create type public.domain_status as enum (
  'PENDING',
  'VERIFYING',
  'ACTIVE',
  'FAILED',
  'REMOVED'
);

create type public.product_availability as enum (
  'DRAFT',
  'AVAILABLE',
  'SOLD_OUT',
  'ARCHIVED'
);

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  -- The platform subdomain label, without the platform domain suffix. Unique
  -- globally because it resolves without any tenant context.
  subdomain text not null,
  status public.store_status not null default 'DRAFT',
  currency text not null default 'USD',
  locale text not null default 'en',
  timezone text not null default 'UTC',
  created_by uuid not null references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint stores_subdomain_format
    check (subdomain ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$'),
  constraint stores_subdomain_unique unique (subdomain),
  constraint stores_currency_format check (currency ~ '^[A-Z]{3}$')
);

create index stores_workspace_idx on public.stores (workspace_id, created_at desc);
create index stores_workspace_status_idx on public.stores (workspace_id, status);

create trigger stores_set_updated_at
  before update on public.stores
  for each row
  execute function public.set_updated_at();

-- One-to-one presentation and contact configuration. Sensitive provider
-- credentials are referenced elsewhere, never embedded here, because this row
-- is readable by every member of the workspace.
create table public.store_settings (
  store_id uuid primary key references public.stores (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  tagline text,
  description text,
  contact_email text,
  support_url text,
  seo_title text,
  seo_description text,
  -- Branding and notification preferences, kept as validated JSON so the shape
  -- can grow without a migration for every new toggle.
  branding jsonb not null default '{}'::jsonb,
  notifications jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger store_settings_set_updated_at
  before update on public.store_settings
  for each row
  execute function public.set_updated_at();

-- The plan allows one product per store (requirement 15.1). The unique
-- constraint encodes that rule rather than trusting application code to.
create table public.products (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  title text not null,
  description text,
  -- Integer minor units, per requirement 24.3: never floating point money.
  price_minor integer not null default 0,
  compare_at_price_minor integer,
  currency text not null default 'USD',
  availability public.product_availability not null default 'DRAFT',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint products_one_per_store unique (store_id),
  constraint products_price_non_negative check (price_minor >= 0),
  constraint products_compare_price_non_negative check (
    compare_at_price_minor is null or compare_at_price_minor >= 0
  ),
  constraint products_currency_format check (currency ~ '^[A-Z]{3}$')
);

create trigger products_set_updated_at
  before update on public.products
  for each row
  execute function public.set_updated_at();

-- Domain registry (requirement 14.4).
--
-- Authoritative here; Cloudflare KV is only a cache of this. Hostnames are
-- globally unique because that is what resolves a request to a tenant, so the
-- constraint - not a provider API check - is what prevents duplicate claims.
create table public.domains (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  hostname text not null,
  type public.domain_type not null,
  status public.domain_status not null default 'PENDING',
  is_canonical boolean not null default false,
  provider_reference text,
  verified_at timestamptz,
  last_checked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint domains_hostname_unique unique (hostname),
  constraint domains_hostname_normalized check (hostname = lower(hostname))
);

create index domains_store_idx on public.domains (store_id, status);

-- At most one canonical domain per store.
create unique index domains_one_canonical_per_store
  on public.domains (store_id)
  where is_canonical;

create trigger domains_set_updated_at
  before update on public.domains
  for each row
  execute function public.set_updated_at();
