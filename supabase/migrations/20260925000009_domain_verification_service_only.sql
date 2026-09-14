-- Domain verification must be performed by the server, not asserted by a client.
--
-- `record_custom_domain_check` was granted to `authenticated`, and it trusts its
-- `p_verified` argument. That made the DNS check advisory: a merchant could call
-- the RPC directly with `p_verified := true` and activate any hostname they had
-- added, without ever publishing the TXT or CNAME record - and then make it
-- canonical, so the platform would emit canonical URLs and a Meta
-- `event_source_url` for a domain they do not own.
--
-- The proof of ownership only exists in `lib/domains/dns.ts`, which the database
-- cannot run. So the check moves to the server, which performs the lookup and
-- then records the outcome with the service role - the same shape as the payment
-- webhook, where the adapter verifies and the database only records.
--
-- The function keeps its membership predicate for the case where a session does
-- reach it (a future caller, a mistake), so it still refuses a non-member rather
-- than trusting whatever is handed to it.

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

-- The proof of ownership is the DNS lookup, and only the server can make it.
revoke execute on function public.record_custom_domain_check(uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.record_custom_domain_check(uuid, boolean, text)
  to service_role;
