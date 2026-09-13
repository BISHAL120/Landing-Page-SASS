-- Marketplace: the section catalogue, workspace ownership, and where a variant
-- is actually installed.
--
-- Requirement 13. A merchant browses a curated catalogue of *compiled* sections,
-- owns some of them, and adds the ones they own to a page. Four facts are kept
-- apart on purpose:
--
--   what a variant is          -> marketplace_items / marketplace_variants,
--                                 keyed by the compiled registry key
--   how it may be obtained     -> marketplace_prices.entitlement_type
--   who already owns it        -> workspace_library_items
--   where it is in use         -> section_installations
--
-- Nothing here is executable. A variant is a pointer at code compiled into the
-- build, and the storefront renders only what the registry resolves
-- (lib/sections/registry.ts). A catalogue row that references a deleted
-- component renders nothing rather than loading anything.
--
-- Only an operator writes catalogue rows (admin_* functions in the next
-- migration) and only the functions in the next migration write library and
-- installation rows. No table here grants a client an INSERT or UPDATE:
-- ownership is not something a browser gets to assert.

create type public.marketplace_lifecycle as enum ('DRAFT', 'PUBLISHED', 'RETIRED');

-- How a variant is unlocked.
--
--   FREE      available to every workspace
--   PLAN      consumes one of the plan's included premium sections
--   PURCHASE  a one-time workspace purchase (arrives with the paid slice)
create type public.marketplace_entitlement_type as enum ('FREE', 'PLAN', 'PURCHASE');

-- How a workspace came to own a variant. Kept on the row rather than inferred,
-- because "why does this workspace have it" has to be answerable years later
-- after a plan or a promotion has changed.
create type public.library_source as enum ('FREE', 'PLAN', 'PURCHASE', 'GRANT');

create type public.library_status as enum ('ACTIVE', 'REVOKED');

-- ---------------------------------------------------------------------------
-- marketplace_items
-- ---------------------------------------------------------------------------
-- The commercial grouping: one card in the catalogue, one or more variants
-- behind it (for example v1 and v2 of the same section).
--
-- `category` is plain text rather than an enum mirroring SectionCategory. The
-- category comes from the compiled registry, which is where it is validated;
-- duplicating the list here would mean a migration every time a new category is
-- introduced, and the catalogue sync would fail on a value the code considers
-- perfectly valid.

create table public.marketplace_items (
  id uuid primary key default gen_random_uuid(),
  slug text not null,
  name text not null,
  description text,
  category text not null,
  tags text[] not null default '{}',
  lifecycle public.marketplace_lifecycle not null default 'PUBLISHED',
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint marketplace_items_slug_unique unique (slug),
  constraint marketplace_items_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  constraint marketplace_items_name_not_blank check (length(trim(name)) > 0)
);

create trigger marketplace_items_set_updated_at
  before update on public.marketplace_items
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- marketplace_variants
-- ---------------------------------------------------------------------------
-- The link between a catalogue entry and the code that renders it.
--
-- `registry_key` is generated rather than stored by hand so it cannot disagree
-- with the three columns it is built from. It is the same format as
-- sectionKey() in lib/sections/types.ts, which is what lets a page document's
-- instance be matched to a catalogue row without a lookup table.

create table public.marketplace_variants (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.marketplace_items (id) on delete cascade,
  component text not null,
  variant text not null,
  version integer not null,
  registry_key text generated always as (
    (component || '/' || variant || '@' || version::text)
  ) stored,
  lifecycle public.marketplace_lifecycle not null default 'PUBLISHED',
  -- A retired variant points at what a merchant should move to (requirement
  -- 13.4). The migration itself is a later slice; the column exists so the
  -- deprecation flow does not need a schema change to describe its target.
  replaced_by_variant_id uuid references public.marketplace_variants (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint marketplace_variants_identity unique (component, variant, version),
  constraint marketplace_variants_registry_key_unique unique (registry_key),
  constraint marketplace_variants_version_positive check (version >= 1)
);

create trigger marketplace_variants_set_updated_at
  before update on public.marketplace_variants
  for each row
  execute function public.set_updated_at();

create index marketplace_variants_item_idx on public.marketplace_variants (item_id);

-- ---------------------------------------------------------------------------
-- marketplace_prices
-- ---------------------------------------------------------------------------
-- How a variant may be obtained, and for how much.
--
-- `entitlement_type` lives here rather than on the variant because it is a
-- commercial term, and commercial terms change without the code changing. A
-- variant with no active price row is treated as FREE by the entitlement
-- function: that is what keeps every compiled section usable before the
-- catalogue has been published, instead of locking merchants out of sections
-- that were already available to them.
--
-- Only one price may be active at a time, enforced by a partial unique index
-- rather than by application code remembering to close the previous one.

create table public.marketplace_prices (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.marketplace_variants (id) on delete cascade,
  entitlement_type public.marketplace_entitlement_type not null,
  currency text not null default 'USD',
  amount_minor integer not null default 0,
  active boolean not null default true,
  active_from timestamptz not null default now(),
  active_to timestamptz,
  created_at timestamptz not null default now(),

  constraint marketplace_prices_amount_not_negative check (amount_minor >= 0),
  constraint marketplace_prices_currency_format check (currency ~ '^[A-Z]{3}$'),
  -- A free or plan-included variant cannot carry a price. This is the check that
  -- stops "PLAN but $5" existing as a row somebody has to notice later.
  constraint marketplace_prices_amount_matches_type check (
    entitlement_type = 'PURCHASE' or amount_minor = 0
  )
);

create unique index marketplace_prices_one_active_per_variant
  on public.marketplace_prices (variant_id)
  where active and active_to is null;

create index marketplace_prices_variant_idx on public.marketplace_prices (variant_id);

-- ---------------------------------------------------------------------------
-- workspace_library_items
-- ---------------------------------------------------------------------------
-- What a workspace owns. Ownership is per variant, and the entitlement function
-- additionally treats ownership of any variant of an item as ownership of all
-- of them — a v1 -> v2 release must not un-own a paying merchant.
--
-- One ACTIVE row per (workspace, variant) is enforced by a partial unique index,
-- which is what makes installing twice an idempotent no-op rather than a
-- duplicate to be cleaned up later.

create table public.workspace_library_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  variant_id uuid not null references public.marketplace_variants (id) on delete cascade,
  source public.library_source not null,
  -- A grant id, a purchase id: whatever produced this row. Text rather than a
  -- foreign key because the referencing table differs by source and the
  -- purchase ledger arrives in a later slice.
  source_id text,
  status public.library_status not null default 'ACTIVE',
  reason text,
  -- Who caused this row to exist. Despite the name it is not only operators: a
  -- merchant adding a FREE or PLAN section records the acting member here, and a
  -- grant records the operator. `source` is what says which it was.
  granted_by uuid references public.profiles (id) on delete set null,
  acquired_at timestamptz not null default now(),
  revoked_at timestamptz,

  constraint workspace_library_items_revoke_has_timestamp check (
    (status = 'REVOKED') = (revoked_at is not null)
  )
);

create unique index workspace_library_items_one_active
  on public.workspace_library_items (workspace_id, variant_id)
  where status = 'ACTIVE';

-- The allowance is a count of active PLAN rows, so this index is what the
-- entitlement function counts.
create index workspace_library_items_allowance_idx
  on public.workspace_library_items (workspace_id, source)
  where status = 'ACTIVE';

create index workspace_library_items_variant_idx
  on public.workspace_library_items (variant_id);

-- ---------------------------------------------------------------------------
-- section_installations
-- ---------------------------------------------------------------------------
-- Where a variant is used (requirement 24.2). Ownership lives in the library;
-- this records placement, so removing a section from a store does not revoke
-- what the workspace paid for.
--
-- The page document remains the source of truth for what renders — this is a
-- record of intent that the library screen reads, not a second rendering path.

create table public.section_installations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  variant_id uuid not null references public.marketplace_variants (id) on delete cascade,
  installed_by uuid references public.profiles (id) on delete set null,
  installed_at timestamptz not null default now(),
  removed_at timestamptz,

  constraint section_installations_store_variant_unique unique (store_id, variant_id)
);

create index section_installations_workspace_idx
  on public.section_installations (workspace_id);

create index section_installations_variant_idx
  on public.section_installations (variant_id);
