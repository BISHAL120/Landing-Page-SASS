-- Fulfilling the deferred Cloudflare for SaaS step (requirement 21.4's shape,
-- applied to domains).
--
-- `add_custom_domain` records a `domain_operations` row and performs nothing:
-- creating a custom hostname and its certificate needs the Cloudflare API, which
-- the platform did not hold. Now that it does, a worker claims those rows and
-- settles them - and it is a worker rather than the request that added the domain
-- so a provider outage cannot fail the merchant's action.
--
-- The claim reuses the outbox's shape on purpose, including the lesson the outbox
-- taught: a lease has to be reclaimable, or one dead worker strands the request
-- forever. `updated_at` is the lease (the table's own trigger maintains it), and
-- a PROCESSING row past it comes back.

/**
 * Claims due domain operations.
 *
 * REQUESTED, or a PROCESSING row whose lease has lapsed. Attempts are counted on
 * claim, so a worker that dies is visible in the count rather than invisible.
 */
create or replace function public.claim_domain_operations(
  p_limit integer default 5,
  p_lease interval default interval '5 minutes'
)
returns table (
  operation_id uuid,
  domain_id uuid,
  workspace_id uuid,
  kind text,
  attempts integer,
  hostname text,
  provider_reference text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select o.id
    from public.domain_operations o
    where o.state = 'REQUESTED'
       or (o.state = 'PROCESSING' and o.updated_at <= now() - p_lease)
    order by o.created_at
    limit least(greatest(coalesce(p_limit, 5), 1), 25)
    for update skip locked
  ),
  claimed as (
    update public.domain_operations o
    set state = 'PROCESSING',
        attempts = o.attempts + 1
    from due
    where o.id = due.id
    returning o.id, o.domain_id, o.workspace_id, o.kind, o.attempts
  )
  select c.id, c.domain_id, c.workspace_id, c.kind, c.attempts,
         d.hostname, d.provider_reference
  from claimed c
  join public.domains d on d.id = c.domain_id;
end;
$$;

/**
 * Records what the provider made of a hostname.
 *
 * The certificate is the provider's state, separate from the domain's own
 * verification status: a domain can be ACTIVE (DNS proves ownership and routes)
 * while its certificate is still being issued, and the storefront should say so
 * rather than imply TLS works before it does.
 */
create or replace function public.apply_domain_provisioning(
  target_domain_id uuid,
  p_provider_reference text,
  p_certificate_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_certificate_status not in ('PENDING', 'ACTIVE', 'FAILED') then
    raise exception 'Unknown certificate status' using errcode = '22023';
  end if;

  update public.domains
  set provider_reference = coalesce(p_provider_reference, provider_reference),
      certificate_status = p_certificate_status,
      activated_at = case
        when p_certificate_status = 'ACTIVE' then coalesce(activated_at, now())
        else activated_at
      end,
      last_checked_at = now()
  where id = target_domain_id;

  if not found then
    raise exception 'Unknown domain' using errcode = '22023';
  end if;
end;
$$;

/**
 * Verification now queues provisioning rather than declaring it impossible.
 *
 * The previous version marked the PROVISION request FAILED with "Cloudflare for
 * SaaS is not configured", which was true when it was written and is not any
 * more. A verified domain has to leave its provisioning request claimable, or the
 * worker that can now fulfil it would never see it.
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

  -- Service-role callers have no `auth.uid()`; they are the server, which
  -- already checked membership and that the domain belongs to the store being
  -- configured. A session that somehow reaches this is still held to the
  -- predicate.
  if (select auth.uid()) is not null
     and not public.is_workspace_member(target.workspace_id, 'ADMIN') then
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

    -- Ownership is proved, so the certificate is now the provider's job: the
    -- request is made claimable rather than closed. A request the worker has
    -- already picked up is left alone.
    update public.domain_operations
    set state = 'REQUESTED',
        last_error = null
    where domain_id = target_domain_id
      and kind = 'PROVISION'
      and state in ('REQUESTED', 'FAILED');
  else
    update public.domains
    set status = 'FAILED',
        last_checked_at = now(),
        last_error = left(coalesce(p_detail, 'Verification failed'), 300)
    where id = target_domain_id;
  end if;
end;
$$;

-- Worker-only: claiming drives the provider, and applying states what it said.
revoke execute on function public.claim_domain_operations(integer, interval)
  from public, anon, authenticated;
grant execute on function public.claim_domain_operations(integer, interval)
  to service_role;

revoke execute on function public.apply_domain_provisioning(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.apply_domain_provisioning(uuid, text, text)
  to service_role;
