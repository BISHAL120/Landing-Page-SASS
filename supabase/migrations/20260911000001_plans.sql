-- Plans, immutable plan versions, prices, and the feature catalogue.
--
-- Commercial terms are data, never code. Requirement 8.1 is explicit that
-- numbers and prices must be configurable from the admin dashboard instead of
-- being hard-coded, so nothing here is read from a constant in the application.
--
-- A plan_versions row is immutable once published. Changing a plan produces a
-- new version, and existing subscriptions keep referencing the version they
-- agreed to.

create type public.plan_lifecycle as enum ('DRAFT', 'PUBLISHED', 'RETIRED');

create type public.plan_interval as enum ('MONTHLY', 'YEARLY');

-- How a limit behaves when it is reached (requirement 8.4).
create type public.enforcement_behavior as enum (
  'BLOCK',   -- refuse the operation outright
  'GRACE',   -- allow a configured amount past the limit
  'OVERAGE'  -- allow, and bill the excess
);

create type public.feature_value_type as enum (
  'BOOLEAN',
  'INTEGER',
  'DECIMAL',
  'ENUM'
);

create table public.plans (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  description text,
  lifecycle public.plan_lifecycle not null default 'DRAFT',
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint plans_key_format check (key ~ '^[A-Z][A-Z0-9_]*$')
);

create trigger plans_set_updated_at
  before update on public.plans
  for each row
  execute function public.set_updated_at();

create table public.plan_versions (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.plans (id) on delete cascade,
  version integer not null,
  lifecycle public.plan_lifecycle not null default 'DRAFT',
  effective_from timestamptz,
  effective_to timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint plan_versions_unique_version unique (plan_id, version),
  constraint plan_versions_effective_range check (
    effective_to is null or effective_from is null or effective_to > effective_from
  )
);

create index plan_versions_plan_idx
  on public.plan_versions (plan_id, lifecycle);

create trigger plan_versions_set_updated_at
  before update on public.plan_versions
  for each row
  execute function public.set_updated_at();

create table public.plan_prices (
  id uuid primary key default gen_random_uuid(),
  plan_version_id uuid not null references public.plan_versions (id) on delete cascade,
  currency text not null default 'USD',
  interval public.plan_interval not null,
  -- Integer minor units, per requirement 24.3: never floating point money.
  amount_minor integer not null,
  country text,
  active boolean not null default true,
  created_at timestamptz not null default now(),

  constraint plan_prices_amount_non_negative check (amount_minor >= 0),
  constraint plan_prices_currency_format check (currency ~ '^[A-Z]{3}$')
);

create index plan_prices_version_idx
  on public.plan_prices (plan_version_id, active);

-- The catalogue of things a plan can control.
--
-- Keys are stable identifiers referenced by application code, so they are
-- constrained to a machine-readable shape.
create table public.feature_definitions (
  key text primary key,
  name text not null,
  description text,
  value_type public.feature_value_type not null,
  -- Set for consumable limits that are metered per period (orders, storage).
  unit text,
  -- True when the feature is consumed over a billing period and therefore
  -- needs a usage counter. False for caps that are checked but never accrue
  -- (a maximum upload size, for example) and for plain booleans.
  is_metered boolean not null default false,
  enforcement public.enforcement_behavior not null default 'BLOCK',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint feature_definitions_key_format
    check (key ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  constraint feature_definitions_unit_required
    check (not is_metered or unit is not null)
);

create trigger feature_definitions_set_updated_at
  before update on public.feature_definitions
  for each row
  execute function public.set_updated_at();

-- The value a given plan version grants for a feature.
--
-- Stored as jsonb so one table serves booleans, integers and enums. A JSON
-- null means "unlimited" and is distinct from the row being absent, which
-- means "not granted at all".
create table public.plan_entitlements (
  id uuid primary key default gen_random_uuid(),
  plan_version_id uuid not null references public.plan_versions (id) on delete cascade,
  feature_key text not null references public.feature_definitions (key) on delete restrict,
  value jsonb not null,
  created_at timestamptz not null default now(),

  constraint plan_entitlements_unique_feature unique (plan_version_id, feature_key)
);

create index plan_entitlements_version_idx
  on public.plan_entitlements (plan_version_id);

-- ---------------------------------------------------------------------------
-- Feature catalogue (reference data)
-- ---------------------------------------------------------------------------

insert into public.feature_definitions (key, name, description, value_type, unit, is_metered, enforcement) values
  ('stores.max',         'Stores',            'Maximum stores per workspace',                'INTEGER', 'stores',   true,  'BLOCK'),
  ('orders.monthly',     'Monthly orders',    'Processed orders per billing period',          'INTEGER', 'orders',   true,  'BLOCK'),
  ('products.max',       'Products',          'Products per store',                           'INTEGER', 'products', true,  'BLOCK'),
  ('team.members',       'Team members',      'Active memberships including the owner',       'INTEGER', 'members',  true,  'BLOCK'),
  ('storage.bytes',      'Storage',           'Total media storage in bytes',                 'INTEGER', 'bytes',    true,  'BLOCK'),
  ('sections.plan_included', 'Plan-included premium sections',
     'Premium marketplace sections included without purchase', 'INTEGER', 'sections', true, 'BLOCK'),
  ('media.max_file_bytes','Max upload size',  'Largest single upload in bytes',               'INTEGER', 'bytes',    false, 'BLOCK'),
  ('analytics.basic',    'Basic analytics',   'Views, orders, revenue and conversion rate',   'BOOLEAN', null,       false, 'BLOCK'),
  ('analytics.advanced', 'Advanced analytics','Traffic sources, devices, countries, funnels', 'BOOLEAN', null,       false, 'BLOCK'),
  ('domains.custom',     'Custom domains',    'Attach a custom domain to a store',            'BOOLEAN', null,       false, 'BLOCK'),
  ('integrations.meta_conversion', 'Meta conversion tracking',
     'Per-store Meta Pixel and Conversions API', 'BOOLEAN', null, false, 'BLOCK'),
  ('support.priority',   'Priority support',  'Priority support queue',                       'BOOLEAN', null,       false, 'BLOCK')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Launch plans (reference data)
-- ---------------------------------------------------------------------------
--
-- Requirement 37 lists exact prices and limits as an open product decision, so
-- these are deliberately placeholder values chosen to be obviously editable
-- from the admin dashboard. They exist so the entitlement service has
-- something real to resolve against in every environment.

insert into public.plans (id, key, name, description, lifecycle, sort_order) values
  ('a1000000-0000-4000-8000-000000000001', 'FREE',     'Free',     'Launch a single storefront and validate the idea.', 'PUBLISHED', 10),
  ('a1000000-0000-4000-8000-000000000002', 'STANDARD', 'Standard', 'Growing stores that need analytics and integrations.', 'PUBLISHED', 20),
  ('a1000000-0000-4000-8000-000000000003', 'PREMIUM',  'Premium',  'Highest limits, advanced analytics and dedicated infrastructure.', 'PUBLISHED', 30)
on conflict (key) do nothing;

insert into public.plan_versions (id, plan_id, version, lifecycle, effective_from) values
  ('b2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 1, 'PUBLISHED', now()),
  ('b2000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000002', 1, 'PUBLISHED', now()),
  ('b2000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000003', 1, 'PUBLISHED', now())
on conflict (plan_id, version) do nothing;

-- Prices are in minor units: 2900 = $29.00/month.
insert into public.plan_prices (plan_version_id, currency, interval, amount_minor) values
  ('b2000000-0000-4000-8000-000000000001', 'USD', 'MONTHLY',    0),
  ('b2000000-0000-4000-8000-000000000002', 'USD', 'MONTHLY', 2900),
  ('b2000000-0000-4000-8000-000000000003', 'USD', 'MONTHLY', 9900)
on conflict do nothing;

-- Entitlements. A JSON null is unlimited; an absent row is "not granted".
insert into public.plan_entitlements (plan_version_id, feature_key, value) values
  -- Free
  ('b2000000-0000-4000-8000-000000000001', 'stores.max',                    '1'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'orders.monthly',                '50'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'products.max',                  '1'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'team.members',                  '1'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'storage.bytes',                 '104857600'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'media.max_file_bytes',          '5242880'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'analytics.basic',               'false'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'analytics.advanced',            'false'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'domains.custom',                'false'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'integrations.meta_conversion',  'false'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'sections.plan_included',        '0'::jsonb),
  ('b2000000-0000-4000-8000-000000000001', 'support.priority',              'false'::jsonb),

  -- Standard
  ('b2000000-0000-4000-8000-000000000002', 'stores.max',                    '3'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'orders.monthly',                '1000'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'products.max',                  '1'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'team.members',                  '5'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'storage.bytes',                 '5368709120'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'media.max_file_bytes',          '20971520'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'analytics.basic',               'true'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'analytics.advanced',            'false'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'domains.custom',                'false'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'integrations.meta_conversion',  'true'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'sections.plan_included',        '0'::jsonb),
  ('b2000000-0000-4000-8000-000000000002', 'support.priority',              'false'::jsonb),

  -- Premium
  ('b2000000-0000-4000-8000-000000000003', 'stores.max',                    '20'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'orders.monthly',                'null'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'products.max',                  '1'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'team.members',                  '25'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'storage.bytes',                 '53687091200'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'media.max_file_bytes',          '52428800'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'analytics.basic',               'true'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'analytics.advanced',            'true'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'domains.custom',                'true'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'integrations.meta_conversion',  'true'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'sections.plan_included',        'null'::jsonb),
  ('b2000000-0000-4000-8000-000000000003', 'support.priority',              'true'::jsonb)
on conflict (plan_version_id, feature_key) do nothing;
