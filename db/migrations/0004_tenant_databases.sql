-- Phase D: premium tenant isolated Neon database provisioning + routing.
--
-- The shared Neon database remains the control plane and source of truth for
-- auth, workspaces, billing, plans/entitlements, tenant routing, admin and
-- marketplace/global data. Premium tenants get their own Neon project for
-- business data. This migration adds the routing/registry columns and a durable,
-- resumable provisioning job row per (workspace, idempotency key).
--
-- Connection strings are encrypted by the application (AES-256-GCM, versioned
-- envelope in lib/tenancy/connection-crypto.ts) before they reach
-- connection_string_encrypted. They are never selected by admin/user queries.
--
-- Both tables are service-actor only under RLS: no merchant or anonymous
-- session can read the registry or job ledger directly.

alter table public."tenant_databases"
  add column "neon_project_id" text,
  add column "neon_branch_id" text,
  add column "connection_string_encrypted" text,
  add column "provisioned_at" timestamp with time zone,
  add column "retained_until" timestamp with time zone,
  add column "status" text default 'active'::text not null;

alter table public."tenant_databases"
  add constraint "tenant_databases_status_check"
  check ("status" in ('provisioning', 'active', 'migrating', 'retained', 'failed'));

-- Existing rows were all SHARED/READY before Phase D; map legacy
-- provisioning_status into the new routing lifecycle status.
update public."tenant_databases"
set "status" = case
  when "provisioning_status"::text in ('REQUESTED', 'PROVISIONING') then 'provisioning'
  when "provisioning_status"::text = 'MIGRATING' then 'migrating'
  when "provisioning_status"::text = 'FAILED' then 'failed'
  else 'active'
end;

create unique index tenant_databases_neon_project_unique
  on public."tenant_databases" ("neon_project_id")
  where "neon_project_id" is not null;

create index tenant_databases_status_idx
  on public."tenant_databases" ("status", "storage_mode");

create table public."provisioning_jobs" (
  "id" uuid default gen_random_uuid() not null,
  "workspace_id" uuid not null,
  "kind" text not null,
  "idempotency_key" text not null,
  "status" text default 'pending'::text not null,
  "current_step" text,
  "steps" jsonb default '{}'::jsonb not null,
  "attempts" integer default 0 not null,
  "error_code" text,
  "error_detail" text,
  "requested_by" uuid,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "completed_at" timestamp with time zone,
  constraint "provisioning_jobs_kind_check"
    check ("kind" in ('upgrade', 'downgrade', 'retention_purge')),
  constraint "provisioning_jobs_status_check"
    check ("status" in ('pending', 'running', 'completed', 'failed', 'cancelled')),
  constraint "provisioning_jobs_attempts_non_negative"
    check ("attempts" >= 0),
  constraint "provisioning_jobs_idempotency_unique"
    unique ("workspace_id", "idempotency_key")
);

alter table public."provisioning_jobs"
  add constraint "provisioning_jobs_pkey" PRIMARY KEY ("id");

alter table public."provisioning_jobs"
  add constraint "provisioning_jobs_workspace_id_fkey"
  foreign key ("workspace_id") REFERENCES public."workspaces"("id") ON DELETE CASCADE;

alter table public."provisioning_jobs"
  add constraint "provisioning_jobs_requested_by_fkey"
  foreign key ("requested_by") REFERENCES public."profiles"("id") ON DELETE SET NULL;

create index provisioning_jobs_workspace_idx
  on public."provisioning_jobs" ("workspace_id", "created_at" desc);

create index provisioning_jobs_status_idx
  on public."provisioning_jobs" ("status", "created_at");

create trigger provisioning_jobs_set_updated_at
  before update on public."provisioning_jobs"
  for each row execute function public.set_updated_at();

alter table public."provisioning_jobs" enable row level security;

create policy "provisioning_jobs_service_all"
  on public."provisioning_jobs"
  for all
  using (public.app_current_actor() = 'service'::text)
  with check (public.app_current_actor() = 'service'::text);
