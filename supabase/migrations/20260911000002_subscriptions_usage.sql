-- Subscriptions, usage metering, grants, and the tenant registry.

create type public.subscription_status as enum (
  'TRIALING',
  'ACTIVE',
  'PAST_DUE',
  'SUSPENDED',
  'CANCELLED',
  'EXPIRED'
);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- The exact terms the workspace agreed to. Changing plan creates a new
  -- version; this pointer is never repointed without an explicit migration.
  plan_version_id uuid not null references public.plan_versions (id) on delete restrict,
  status public.subscription_status not null default 'ACTIVE',
  current_period_start timestamptz not null default now(),
  current_period_end timestamptz not null,
  grace_ends_at timestamptz,
  suspended_at timestamptz,
  cancelled_at timestamptz,
  cancellation_effective_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Requirement: one current subscription per workspace.
  constraint subscriptions_unique_workspace unique (workspace_id),
  constraint subscriptions_period_order check (current_period_end > current_period_start)
);

create index subscriptions_status_period_idx
  on public.subscriptions (status, current_period_end);

create trigger subscriptions_set_updated_at
  before update on public.subscriptions
  for each row
  execute function public.set_updated_at();

-- Super-admin overrides. Kept separate from plan entitlements so the reason and
-- expiry of a manual exception are always recoverable.
create table public.entitlement_grants (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  feature_key text not null references public.feature_definitions (key) on delete restrict,
  value jsonb not null,
  reason text not null,
  issued_by uuid references public.profiles (id) on delete set null,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),

  constraint entitlement_grants_reason_required check (length(trim(reason)) > 0)
);

create index entitlement_grants_workspace_idx
  on public.entitlement_grants (workspace_id, feature_key)
  where revoked_at is null;

-- Billing/usage window. Counters are keyed by period so a new period naturally
-- resets consumption without a destructive update.
create table public.usage_periods (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  period_start timestamptz not null,
  period_end timestamptz not null,
  -- Set when the period has been closed out and rolled over.
  closed_at timestamptz,
  created_at timestamptz not null default now(),

  constraint usage_periods_unique_start unique (workspace_id, period_start),
  constraint usage_periods_range check (period_end > period_start)
);

create table public.usage_counters (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  resource_key text not null references public.feature_definitions (key) on delete restrict,
  period_start timestamptz not null,
  period_end timestamptz not null,
  -- Snapshot of the limit when the period opened, so a mid-period plan change
  -- cannot retroactively invalidate usage that was already permitted.
  hard_limit integer,
  used integer not null default 0,
  reserved integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint usage_counters_unique_resource unique (workspace_id, resource_key, period_start),
  constraint usage_counters_used_non_negative check (used >= 0),
  constraint usage_counters_reserved_non_negative check (reserved >= 0)
);

create index usage_counters_lookup_idx
  on public.usage_counters (workspace_id, resource_key, period_end desc);

create trigger usage_counters_set_updated_at
  before update on public.usage_counters
  for each row
  execute function public.set_updated_at();

create type public.reservation_state as enum ('RESERVED', 'COMMITTED', 'RELEASED');

-- A reservation is the two-phase form of consuming a limit: hold capacity while
-- the work is in flight, then commit or release.
--
-- The idempotency key is what makes the whole thing safe. Requirement 8.4
-- demands limits cannot be bypassed by concurrent checkouts, and a retried
-- request must not consume the limit twice; both fall out of the unique
-- constraint below.
create table public.usage_reservations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  counter_id uuid not null references public.usage_counters (id) on delete cascade,
  resource_key text not null references public.feature_definitions (key) on delete restrict,
  idempotency_key text not null,
  amount integer not null,
  state public.reservation_state not null default 'RESERVED',
  -- Set when committed, so the caller can link the usage to what consumed it.
  resource_id text,
  created_at timestamptz not null default now(),
  finalized_at timestamptz,

  constraint usage_reservations_unique_key unique (workspace_id, idempotency_key),
  constraint usage_reservations_amount_positive check (amount > 0)
);

create index usage_reservations_counter_idx
  on public.usage_reservations (counter_id, state);

-- Tenant registry (requirement 21.3).
--
-- Every workspace resolves its storage location through this table, never from
-- anything supplied by a request.
create type public.storage_mode as enum ('SHARED', 'DEDICATED');

create type public.provisioning_status as enum (
  'REQUESTED',
  'PROVISIONING',
  'MIGRATING',
  'READY',
  'FAILED'
);

create table public.tenant_databases (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  storage_mode public.storage_mode not null default 'SHARED',
  -- Null while the workspace lives in the shared core project.
  provider_project_ref text,
  provider_database_name text,
  region text,
  -- Envelope-encrypted connection reference. Never a plaintext connection string.
  encrypted_connection_reference text,
  runtime_role text,
  provisioning_status public.provisioning_status not null default 'READY',
  schema_version integer not null default 1,
  last_migrated_at timestamptz,
  last_verified_at timestamptz,
  last_health_at timestamptz,
  -- Why provisioning failed, for operator triage.
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index tenant_databases_mode_idx
  on public.tenant_databases (storage_mode, provisioning_status);

create trigger tenant_databases_set_updated_at
  before update on public.tenant_databases
  for each row
  execute function public.set_updated_at();
