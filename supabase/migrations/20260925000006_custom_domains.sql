-- Custom domains (requirement 14.2).
--
-- A merchant attaches their own hostname to a store, proves they own it, and
-- makes it the store's canonical address. The hostname registry already exists
-- (`domains`), and the platform subdomain is created there by `create_store`.
--
-- What this adds is the lifecycle for a CUSTOM hostname:
--
--   add      -> PENDING, with a challenge token to publish
--   verify   -> the app checks DNS and records what it found
--   canonical-> an ACTIVE domain can take over from the platform subdomain
--   remove   -> REMOVED, and the platform subdomain becomes canonical again
--
-- The provider step (Cloudflare for SaaS custom hostname + certificate) is
-- recorded rather than performed, exactly like tenant provisioning: a
-- `domain_operations` row is durable and audited, and a worker fulfils it once
-- an API token exists. Nothing here pretends a certificate is provisioned when
-- it is not, which is why `certificate_status` is separate from the domain's own
-- verification state.

-- ---------------------------------------------------------------------------
-- 1. Columns the lifecycle needs
-- ---------------------------------------------------------------------------

alter table public.domains
  add column verification_token text,
  add column certificate_status text not null default 'PENDING',
  add column activated_at timestamptz;

comment on column public.domains.verification_token is
  'Published as a TXT record under _bikry-challenge.<hostname> to prove ownership.';
comment on column public.domains.certificate_status is
  'The provider''s certificate state. PENDING until a provisioning worker has run.';

-- ---------------------------------------------------------------------------
-- 2. The deferred provider step
-- ---------------------------------------------------------------------------

-- Mirrors `tenant_operations`: a request is recorded and audited, and performs
-- nothing on its own. Creating a custom hostname and its certificate needs the
-- Cloudflare for SaaS API, and a request that cannot half-provision is safer
-- than one that tries.
create table public.domain_operations (
  id uuid primary key default gen_random_uuid(),
  domain_id uuid not null references public.domains (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null,
  state text not null default 'REQUESTED',
  attempts integer not null default 0,
  provider_reference text,
  last_error text,
  requested_by uuid references public.profiles (id) on delete set null,
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint domain_operations_kind
    check (kind in ('PROVISION', 'REFRESH', 'REMOVE')),
  constraint domain_operations_state
    check (state in ('REQUESTED', 'PROCESSING', 'READY', 'FAILED')),
  constraint domain_operations_attempts_non_negative check (attempts >= 0),
  constraint domain_operations_error_length
    check (last_error is null or length(last_error) <= 500)
);

create index domain_operations_domain_idx
  on public.domain_operations (domain_id, created_at desc);
create index domain_operations_state_idx
  on public.domain_operations (state, created_at desc);

create trigger domain_operations_set_updated_at
  before update on public.domain_operations
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. The lifecycle
-- ---------------------------------------------------------------------------

/** A shape a hostname must have before it is worth looking up. */
create or replace function public.valid_custom_hostname(p_hostname text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_hostname ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$'
    -- The platform's own hostnames are not a merchant's to claim, and neither is
    -- a bare label like `localhost`.
    and p_hostname not like '%.bikry.store'
    and p_hostname <> 'bikry.store';
$$;

/**
 * Attaches a custom hostname to a store.
 *
 * The hostname is unique across the platform (`domains.hostname` is unique), so
 * a claim that collides is refused rather than silently shadowing the existing
 * owner. The plan is checked here, through the entitlement service, rather than
 * in the page that offers the form.
 */
create or replace function public.add_custom_domain(
  target_store_id uuid,
  p_hostname text
)
returns table (
  domain_id uuid,
  hostname text,
  verification_token text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace_id uuid;
  normalized text := lower(btrim(coalesce(p_hostname, '')));
  existing public.domains;
  created_id uuid;
  token text;
begin
  select s.workspace_id into target_workspace_id
  from public.stores s
  where s.id = target_store_id;

  if target_workspace_id is null then
    raise exception 'Unknown store' using errcode = '22023';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not allowed to manage this store''s domains' using errcode = '42501';
  end if;

  if not public.can_use_feature(target_workspace_id, 'domains.custom') then
    raise exception 'Custom domains are not included in this plan' using errcode = '42501';
  end if;

  -- A port or a trailing dot is how a hostname is often pasted in; neither is
  -- part of the name the DNS lookup uses.
  normalized := split_part(normalized, ':', 1);
  normalized := rtrim(normalized, '.');

  if not public.valid_custom_hostname(normalized) then
    raise exception 'That is not a valid domain name' using errcode = '22023';
  end if;

  select * into existing
  from public.domains d
  where d.hostname = normalized;

  if existing.id is not null then
    -- Distinguished from a generic failure so the merchant is told the domain
    -- is taken rather than that something went wrong.
    raise exception 'That domain is already in use' using errcode = '22023';
  end if;

  token := replace(gen_random_uuid()::text, '-', '');

  insert into public.domains (
    workspace_id, store_id, hostname, type, status,
    is_canonical, verification_token
  )
  values (
    target_workspace_id, target_store_id, normalized, 'CUSTOM', 'PENDING',
    false, token
  )
  returning id into created_id;

  insert into public.domain_operations (
    domain_id, workspace_id, kind, reason, requested_by
  )
  values (
    created_id, target_workspace_id, 'PROVISION',
    'Custom domain added', (select auth.uid())
  );

  return query select created_id, normalized, token;
end;
$$;

/**
 * Records the result of the DNS ownership check the app performed.
 *
 * Distinguishing "ownership proved" from "the provider has provisioned a
 * certificate" is the point: an ACTIVE domain is one whose DNS says the
 * merchant owns it and routes to the platform, and `certificate_status` carries
 * the provider's separate state.
 */
create or replace function public.record_custom_domain_check(
  target_domain_id uuid,
  p_verified boolean,
  p_detail text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.domains;
begin
  select * into target from public.domains d where d.id = target_domain_id;

  if target.id is null then
    raise exception 'Unknown domain' using errcode = '22023';
  end if;

  if not public.is_workspace_member(target.workspace_id, 'ADMIN') then
    raise exception 'Not allowed to manage this store''s domains' using errcode = '42501';
  end if;

  if target.type <> 'CUSTOM' then
    raise exception 'Only a custom domain can be verified' using errcode = '22023';
  end if;

  if p_verified then
    update public.domains
    set status = 'ACTIVE',
        verified_at = now(),
        activated_at = coalesce(activated_at, now()),
        last_checked_at = now(),
        last_error = null
    where id = target_domain_id;

    -- Ownership is proved; the certificate is the provider's separate concern.
    update public.domain_operations
    set state = 'FAILED',
        last_error = 'Cloudflare for SaaS is not configured: certificate provisioning is deferred'
    where domain_id = target_domain_id
      and kind = 'PROVISION'
      and state = 'REQUESTED';
  else
    update public.domains
    set status = 'FAILED',
        last_checked_at = now(),
        last_error = left(coalesce(p_detail, 'Verification failed'), 300)
    where id = target_domain_id;
  end if;
end;
$$;

/** Makes one ACTIVE custom domain the store's canonical address. */
create or replace function public.set_canonical_domain(target_domain_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.domains;
begin
  select * into target from public.domains d where d.id = target_domain_id;

  if target.id is null then
    raise exception 'Unknown domain' using errcode = '22023';
  end if;

  if not public.is_workspace_member(target.workspace_id, 'ADMIN') then
    raise exception 'Not allowed to manage this store''s domains' using errcode = '42501';
  end if;

  if target.status <> 'ACTIVE' then
    raise exception 'Only a verified domain can be made canonical' using errcode = '22023';
  end if;

  -- Cleared first: `domains_one_canonical_per_store` is a partial unique index,
  -- so setting one before clearing the other would violate it.
  update public.domains
  set is_canonical = false
  where store_id = target.store_id
    and is_canonical;

  update public.domains
  set is_canonical = true
  where id = target_domain_id;
end;
$$;

/**
 * Detaches a custom domain.
 *
 * The row is kept and marked REMOVED rather than deleted: it is the record that
 * the hostname was once claimed, which is what stops a second merchant claiming
 * it by surprise, and what an operator needs when a DNS change goes wrong.
 * Canonicality returns to whatever the store had before.
 */
create or replace function public.remove_custom_domain(
  target_domain_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.domains;
  fallback_id uuid;
begin
  select * into target from public.domains d where d.id = target_domain_id;

  if target.id is null then
    raise exception 'Unknown domain' using errcode = '22023';
  end if;

  if not public.is_workspace_member(target.workspace_id, 'ADMIN') then
    raise exception 'Not allowed to manage this store''s domains' using errcode = '42501';
  end if;

  if target.type <> 'CUSTOM' then
    raise exception 'The platform subdomain cannot be removed' using errcode = '22023';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A removal needs a reason' using errcode = '22023';
  end if;

  update public.domains
  set status = 'REMOVED',
      is_canonical = false,
      last_checked_at = now()
  where id = target_domain_id;

  -- The store must keep exactly one canonical address: the platform subdomain
  -- is always ACTIVE and always present.
  if target.is_canonical then
    select d.id into fallback_id
    from public.domains d
    where d.store_id = target.store_id
      and d.type = 'SUBDOMAIN'
      and d.status = 'ACTIVE'
    limit 1;

    if fallback_id is not null then
      update public.domains set is_canonical = true where id = fallback_id;
    end if;
  end if;

  insert into public.domain_operations (
    domain_id, workspace_id, kind, reason, requested_by
  )
  values (
    target_domain_id, target.workspace_id, 'REMOVE', trim(p_reason), (select auth.uid())
  );
end;
$$;

/** A worker's record of what it did, or could not do, with a request. */
create or replace function public.settle_domain_operation(
  p_operation_id uuid,
  p_state text,
  p_error text default null,
  p_provider_reference text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_state not in ('PROCESSING', 'READY', 'FAILED') then
    raise exception 'Unknown operation state' using errcode = '22023';
  end if;

  update public.domain_operations
  set state = p_state,
      attempts = attempts + 1,
      last_error = case when p_error is null then last_error else left(p_error, 500) end,
      provider_reference = coalesce(p_provider_reference, provider_reference)
  where id = p_operation_id;

  if not found then
    raise exception 'Unknown operation' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Privileges
-- ---------------------------------------------------------------------------

-- Merchant-facing; membership and the plan are checked inside.
revoke execute on function public.add_custom_domain(uuid, text) from public, anon;
grant execute on function public.add_custom_domain(uuid, text) to authenticated, service_role;

revoke execute on function public.record_custom_domain_check(uuid, boolean, text)
  from public, anon;
grant execute on function public.record_custom_domain_check(uuid, boolean, text)
  to authenticated, service_role;

revoke execute on function public.set_canonical_domain(uuid) from public, anon;
grant execute on function public.set_canonical_domain(uuid) to authenticated, service_role;

revoke execute on function public.remove_custom_domain(uuid, text) from public, anon;
grant execute on function public.remove_custom_domain(uuid, text)
  to authenticated, service_role;

-- Worker-only.
revoke execute on function public.settle_domain_operation(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.settle_domain_operation(uuid, text, text, text)
  to service_role;
