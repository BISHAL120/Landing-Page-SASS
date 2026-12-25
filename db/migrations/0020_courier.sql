-- Phase FEAT-COURIER: Bangladesh courier integration (Steadfast first).
--
-- Per-store courier credentials are entered by the seller in the dashboard and
-- encrypted by the application (AES-256-GCM, lib/courier/crypto.ts) before they
-- reach api_key_ciphertext / secret_key_ciphertext. The key lives in an
-- application secret (COURIER_ENCRYPTION_KEY), never in the database.
--
-- All courier writes (credential upsert, booking transitions, status sync,
-- webhook processing) run as the service actor after an explicit membership +
-- permission check in lib/courier/actions.ts. Members get SELECT-only policies
-- on their own workspace's rows so the dashboard can render status; the
-- encrypted columns are not selected by any page/query path.
--
-- Customer PII (name/phone/address) is read from public.orders at send time and
-- is deliberately not copied into courier tables.

create type public.courier_status as enum (
  'PENDING',
  'BOOKED',
  'FAILED',
  'IN_TRANSIT',
  'DELIVERED',
  'PARTIAL_DELIVERED',
  'RETURNED',
  'ON_HOLD',
  'CANCELLED'
);

create table public."store_courier_integrations" (
  "id" uuid default gen_random_uuid() not null,
  "workspace_id" uuid not null,
  "store_id" uuid not null,
  "provider" text default 'STEADFAST'::text not null,
  "enabled" boolean default false not null,
  "api_key_ciphertext" text,
  "secret_key_ciphertext" text,
  "pickup_store_id" text,
  "pickup_address" text,
  "pickup_phone" text,
  "last_verified_at" timestamp with time zone,
  "last_verification_status" text,
  "last_verification_error" text,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  constraint "store_courier_integrations_pkey" primary key ("id"),
  constraint "store_courier_integrations_unique" unique ("store_id", "provider"),
  constraint "store_courier_integrations_provider_check"
    check ("provider" in ('STEADFAST', 'PATHAO', 'REDX')),
  constraint "store_courier_integrations_enabled_credentials"
    check (
      not "enabled"
      or ("api_key_ciphertext" is not null and "secret_key_ciphertext" is not null)
    ),
  constraint "store_courier_integrations_pickup_lengths"
    check (
      ("pickup_store_id" is null or length("pickup_store_id") <= 120)
      and ("pickup_address" is null or length("pickup_address") <= 500)
      and ("pickup_phone" is null or length("pickup_phone") <= 40)
    ),
  constraint "store_courier_integrations_verification_lengths"
    check (
      ("last_verification_status" is null or length("last_verification_status") <= 40)
      and ("last_verification_error" is null or length("last_verification_error") <= 500)
    )
);

alter table public."store_courier_integrations"
  add constraint "store_courier_integrations_workspace_id_fkey"
    foreign key ("workspace_id") references public."workspaces"("id") on delete cascade;

alter table public."store_courier_integrations"
  add constraint "store_courier_integrations_store_id_fkey"
    foreign key ("store_id") references public."stores"("id") on delete cascade;

create index store_courier_integrations_workspace_idx
  on public."store_courier_integrations" ("workspace_id");

create table public."courier_consignments" (
  "id" uuid default gen_random_uuid() not null,
  "workspace_id" uuid not null,
  "store_id" uuid not null,
  "order_id" uuid not null,
  "provider" text not null,
  "status" public.courier_status default 'PENDING'::public.courier_status not null,
  "consignment_id" text,
  "tracking_code" text,
  "provider_status" text,
  "invoice" text not null,
  "cod_amount_minor" integer default 0 not null,
  "attempts" integer default 0 not null,
  "last_error" text,
  "requested_at" timestamp with time zone default now() not null,
  "booked_at" timestamp with time zone,
  "last_status_synced_at" timestamp with time zone,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  constraint "courier_consignments_pkey" primary key ("id"),
  constraint "courier_consignments_order_unique" unique ("order_id"),
  constraint "courier_consignments_provider_check"
    check ("provider" in ('STEADFAST', 'PATHAO', 'REDX')),
  constraint "courier_consignments_cod_non_negative" check ("cod_amount_minor" >= 0),
  constraint "courier_consignments_attempts_non_negative" check ("attempts" >= 0),
  constraint "courier_consignments_error_length"
    check ("last_error" is null or length("last_error") <= 500),
  constraint "courier_consignments_provider_status_length"
    check ("provider_status" is null or length("provider_status") <= 120),
  constraint "courier_consignments_consignment_id_length"
    check ("consignment_id" is null or length("consignment_id") <= 120),
  constraint "courier_consignments_tracking_code_length"
    check ("tracking_code" is null or length("tracking_code") <= 120)
);

alter table public."courier_consignments"
  add constraint "courier_consignments_workspace_id_fkey"
    foreign key ("workspace_id") references public."workspaces"("id") on delete cascade;

alter table public."courier_consignments"
  add constraint "courier_consignments_store_id_fkey"
    foreign key ("store_id") references public."stores"("id") on delete cascade;

alter table public."courier_consignments"
  add constraint "courier_consignments_order_id_fkey"
    foreign key ("order_id") references public."orders"("id") on delete cascade;

create unique index courier_consignments_provider_ref_unique
  on public."courier_consignments" ("provider", "consignment_id")
  where "consignment_id" is not null;

create index courier_consignments_workspace_idx
  on public."courier_consignments" ("workspace_id", "created_at" desc);

create index courier_consignments_store_status_idx
  on public."courier_consignments" ("workspace_id", "store_id", "status");

create table public."courier_webhook_events" (
  "id" uuid default gen_random_uuid() not null,
  "workspace_id" uuid,
  "provider" text not null,
  "dedupe_key" text not null,
  "consignment_id" text,
  "tracking_code" text,
  "provider_status" text,
  "received_at" timestamp with time zone default now() not null,
  "processed_at" timestamp with time zone,
  constraint "courier_webhook_events_pkey" primary key ("id"),
  constraint "courier_webhook_events_unique" unique ("provider", "dedupe_key"),
  constraint "courier_webhook_events_provider_check"
    check ("provider" in ('STEADFAST', 'PATHAO', 'REDX')),
  constraint "courier_webhook_events_dedupe_length"
    check (length("dedupe_key") > 0 and length("dedupe_key") <= 256)
);

alter table public."courier_webhook_events"
  add constraint "courier_webhook_events_workspace_id_fkey"
    foreign key ("workspace_id") references public."workspaces"("id") on delete set null;

create index courier_webhook_events_received_idx
  on public."courier_webhook_events" ("received_at" desc);

create table public."courier_audit_events" (
  "id" uuid default gen_random_uuid() not null,
  "workspace_id" uuid not null,
  "actor_id" uuid,
  "action" text not null,
  "store_id" uuid,
  "order_id" uuid,
  "consignment_id" uuid,
  "details" jsonb default '{}'::jsonb not null,
  "created_at" timestamp with time zone default now() not null,
  constraint "courier_audit_events_pkey" primary key ("id"),
  constraint "courier_audit_events_action_required"
    check (length(btrim("action")) > 0),
  constraint "courier_audit_events_action_length"
    check (length("action") <= 80)
);

-- No foreign keys on the append-only audit ledger: ON DELETE SET NULL/CASCADE
-- would run an UPDATE/DELETE that the append-only trigger refuses, and audit
-- rows should remain readable after an order, store or workspace is removed.
-- Tenant scoping still comes from workspace_id plus the RLS predicate.

create index courier_audit_events_workspace_idx
  on public."courier_audit_events" ("workspace_id", "created_at" desc);

create index courier_audit_events_order_idx
  on public."courier_audit_events" ("order_id", "created_at" desc);

create or replace function public.courier_audit_events_is_append_only()
  returns trigger
  language plpgsql
  set search_path to ''
as $function$
begin
  raise exception 'Courier audit log is append-only'
    using errcode = '42501';
end;
$function$;

create trigger courier_audit_events_no_update
  before update or delete on public."courier_audit_events"
  for each row execute function public.courier_audit_events_is_append_only();

create trigger store_courier_integrations_set_updated_at
  before update on public."store_courier_integrations"
  for each row execute function public.set_updated_at();

create trigger courier_consignments_set_updated_at
  before update on public."courier_consignments"
  for each row execute function public.set_updated_at();

alter table public."store_courier_integrations" enable row level security;
alter table public."courier_consignments" enable row level security;
alter table public."courier_webhook_events" enable row level security;
alter table public."courier_audit_events" enable row level security;

create policy "store_courier_integrations_select_member"
  on public."store_courier_integrations"
  for select
  using (
    public.app_current_actor() = 'user'::text
    and public.is_workspace_member(workspace_id)
  );

create policy "store_courier_integrations_service_all"
  on public."store_courier_integrations"
  for all
  using (public.app_current_actor() = 'service'::text)
  with check (public.app_current_actor() = 'service'::text);

create policy "courier_consignments_select_member"
  on public."courier_consignments"
  for select
  using (
    public.app_current_actor() = 'user'::text
    and public.is_workspace_member(workspace_id)
  );

create policy "courier_consignments_service_all"
  on public."courier_consignments"
  for all
  using (public.app_current_actor() = 'service'::text)
  with check (public.app_current_actor() = 'service'::text);

create policy "courier_webhook_events_service_all"
  on public."courier_webhook_events"
  for all
  using (public.app_current_actor() = 'service'::text)
  with check (public.app_current_actor() = 'service'::text);

create policy "courier_audit_events_select_member"
  on public."courier_audit_events"
  for select
  using (
    public.app_current_actor() = 'user'::text
    and public.is_workspace_member(workspace_id)
  );

create policy "courier_audit_events_service_all"
  on public."courier_audit_events"
  for all
  using (public.app_current_actor() = 'service'::text)
  with check (public.app_current_actor() = 'service'::text);
