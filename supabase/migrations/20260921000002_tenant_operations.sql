-- Tenant operations: the ledger of provisioning and schema-migration requests.
--
-- `tenant_databases` records where a workspace lives *now*. It cannot record a
-- request to move it, because a request is a thing that can fail, be retried and
-- be audited on its own — which is what this table is for (requirement 19.3:
-- inspect provisioning and schema version, run approved migrations, retry failed
-- jobs; requirement 21.5's REQUESTED → PROVISIONING → MIGRATING → READY/FAILED).
--
-- What this does NOT do is move any data. Creating a dedicated Supabase project,
-- applying the tenant schema, copying workspace data and cutting the registry
-- over (requirement 21.6) needs the Management API and a master encryption key
-- for the connection reference, neither of which is available yet. A row here is
-- a durable, audited REQUEST that a worker will pick up when that lands; the
-- functions deliberately never touch `storage_mode` or the connection columns,
-- so a request cannot half-migrate a tenant.

create type public.tenant_operation_kind as enum ('PROVISION_DEDICATED', 'MIGRATE_SCHEMA');

create type public.tenant_operation_state as enum (
  'REQUESTED', 'PROVISIONING', 'MIGRATING', 'READY', 'FAILED', 'CANCELLED'
);

create table public.tenant_operations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind public.tenant_operation_kind not null,
  -- The desired end state, not the current one. `storage_mode` on the registry
  -- row is what a tenant actually lives on.
  target_mode public.storage_mode,
  target_schema_version integer,
  state public.tenant_operation_state not null default 'REQUESTED',
  -- Free-text progress marker for the worker ("creating project", "copying
  -- stores") so an operator can see where a stuck job stopped.
  step text,
  attempts integer not null default 0,
  progress integer not null default 0,
  error_code text,
  error_detail text,
  requested_by uuid references public.profiles (id) on delete set null,
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  reason text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint tenant_operations_progress_range check (progress between 0 and 100),
  constraint tenant_operations_attempts_non_negative check (attempts >= 0)
);

create trigger tenant_operations_set_updated_at
  before update on public.tenant_operations
  for each row
  execute function public.set_updated_at();

create index tenant_operations_workspace_idx
  on public.tenant_operations (workspace_id, requested_at desc);
create index tenant_operations_state_idx
  on public.tenant_operations (state, requested_at);

-- No client policy: this describes where tenant data lives. Operators read it
-- through the service client behind the admin guard, and nothing else may.
alter table public.tenant_operations enable row level security;
revoke all on table public.tenant_operations from anon, authenticated;
grant all on table public.tenant_operations to service_role;

-- ---------------------------------------------------------------------------
-- Requesting an operation
-- ---------------------------------------------------------------------------

/**
 * Queues a provisioning or migration request. It does not perform it.
 *
 * The target is derived rather than supplied so a caller cannot ask for an
 * arbitrary end state: a dedicated provisioning request targets DEDICATED, and a
 * migration targets the next schema version. The registry row is left untouched;
 * only a worker that completes the cutover may change it.
 */
create or replace function public.admin_request_tenant_operation(
  p_workspace_id uuid,
  p_kind text,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  operation_kind public.tenant_operation_kind;
  registry public.tenant_databases;
  operation_id uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A reason is required' using errcode = '22023';
  end if;

  if length(trim(p_reason)) > 500 then
    raise exception 'Keep the reason under 500 characters' using errcode = '22023';
  end if;

  if p_kind not in ('PROVISION_DEDICATED', 'MIGRATE_SCHEMA') then
    raise exception 'Unsupported operation' using errcode = '22023';
  end if;

  operation_kind := p_kind::public.tenant_operation_kind;

  if not exists (select 1 from public.workspaces w where w.id = p_workspace_id) then
    raise exception 'Unknown workspace' using errcode = '22023';
  end if;

  -- Serialise the open-request check with the insert, so two concurrent requests
  -- cannot both pass it.
  perform pg_advisory_xact_lock(
    hashtext('tenant-operation:' || p_workspace_id::text)
  );

  -- One open request per kind: a second request while one is in flight would be
  -- a race against the worker rather than a second attempt.
  if exists (
    select 1
    from public.tenant_operations o
    where o.workspace_id = p_workspace_id
      and o.kind = operation_kind
      and o.state in ('REQUESTED', 'PROVISIONING', 'MIGRATING')
  ) then
    raise exception 'That operation is already in progress' using errcode = '22023';
  end if;

  select * into registry
  from public.tenant_databases t
  where t.workspace_id = p_workspace_id;

  if registry.workspace_id is null then
    raise exception 'This workspace has no tenant registry row' using errcode = '22023';
  end if;

  if operation_kind = 'PROVISION_DEDICATED'
     and registry.storage_mode = 'DEDICATED' then
    raise exception 'This workspace is already on dedicated storage'
      using errcode = '22023';
  end if;

  insert into public.tenant_operations (
    workspace_id, kind, target_mode, target_schema_version, state, reason,
    requested_by
  )
  values (
    p_workspace_id,
    operation_kind,
    case when operation_kind = 'PROVISION_DEDICATED' then 'DEDICATED'::public.storage_mode end,
    case when operation_kind = 'MIGRATE_SCHEMA' then registry.schema_version + 1 end,
    'REQUESTED',
    trim(p_reason),
    (select auth.uid())
  )
  returning id into operation_id;

  perform public.record_platform_audit(
    'tenant.operation_requested',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object(
      'operationId', operation_id::text,
      'kind', operation_kind,
      'reason', trim(p_reason)
    )
  );

  return operation_id;
end;
$$;

/**
 * Puts a failed operation back in the queue.
 *
 * Only a FAILED row is retryable, and the attempts counter resets because a job
 * that finally gets attention deserves the full budget.
 */
create or replace function public.admin_retry_tenant_operation(
  p_operation_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  operation public.tenant_operations;
  affected integer;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A reason is required' using errcode = '22023';
  end if;

  if length(trim(p_reason)) > 500 then
    raise exception 'Keep the reason under 500 characters' using errcode = '22023';
  end if;

  select * into operation
  from public.tenant_operations o
  where o.id = p_operation_id;

  if operation.id is null then
    raise exception 'Unknown operation' using errcode = '22023';
  end if;

  update public.tenant_operations
  set state = 'REQUESTED',
      attempts = 0,
      progress = 0,
      step = null,
      error_code = null,
      error_detail = null,
      requested_at = now(),
      requested_by = (select auth.uid()),
      started_at = null,
      completed_at = null
  where id = p_operation_id
    and state = 'FAILED';

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'Only a failed operation can be retried' using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'tenant.operation_retried',
    'workspace',
    operation.workspace_id::text,
    jsonb_build_object(
      'operationId', p_operation_id::text,
      'kind', operation.kind,
      'reason', trim(p_reason)
    )
  );
end;
$$;

revoke execute on function public.admin_request_tenant_operation(uuid, text, text)
  from public, anon;
grant execute on function public.admin_request_tenant_operation(uuid, text, text)
  to authenticated, service_role;

/**
 * Withdraws a queued operation.
 *
 * Without this a mis-clicked request is permanent: only one may be open per kind,
 * so it blocks a corrected one, and retry only accepts a FAILED row. Cancelling
 * writes the audit trail rather than deleting the row.
 */
create or replace function public.admin_cancel_tenant_operation(
  p_operation_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  operation public.tenant_operations;
  affected integer;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A reason is required' using errcode = '22023';
  end if;

  if length(trim(p_reason)) > 500 then
    raise exception 'Keep the reason under 500 characters' using errcode = '22023';
  end if;

  select * into operation
  from public.tenant_operations o
  where o.id = p_operation_id;

  if operation.id is null then
    raise exception 'Unknown operation' using errcode = '22023';
  end if;

  update public.tenant_operations
  set state = 'CANCELLED',
      step = null,
      error_code = null,
      error_detail = null,
      completed_at = now()
  where id = p_operation_id
    and state in ('REQUESTED', 'PROVISIONING', 'MIGRATING');

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'Only an open operation can be cancelled' using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'tenant.operation_cancelled',
    'workspace',
    operation.workspace_id::text,
    jsonb_build_object(
      'operationId', p_operation_id::text,
      'kind', operation.kind,
      'reason', trim(p_reason)
    )
  );
end;
$$;

revoke execute on function public.admin_retry_tenant_operation(uuid, text)
  from public, anon;
grant execute on function public.admin_retry_tenant_operation(uuid, text)
  to authenticated, service_role;

revoke execute on function public.admin_cancel_tenant_operation(uuid, text)
  from public, anon;
grant execute on function public.admin_cancel_tenant_operation(uuid, text)
  to authenticated, service_role;
