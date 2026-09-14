-- The domain-operation lease used a column its own trigger overwrites.
--
-- `claim_domain_operations` (migration 20260925000019) treated `updated_at` as
-- the lease and left it to lapse. But `domain_operations_set_updated_at` sets
-- `updated_at = now()` on *every* update, including the claim's own - so the
-- claim reset the very clock it was reading, a "stale" row could never exist, and
-- a worker that died after claiming would strand the request forever. Exactly the
-- failure the outbox taught us to avoid, reintroduced by reusing a
-- trigger-maintained column.
--
-- The outbox solves this with a dedicated writer-owned column, so this does the
-- same: `next_attempt_at` is set by the claim and read by the claim, and no
-- trigger touches it.
--
-- This is a corrected replacement, not an edit of a shipped migration.

alter table public.domain_operations
  add column next_attempt_at timestamptz not null default now();

comment on column public.domain_operations.next_attempt_at is
  'The lease. A PROCESSING row past this is claimable again; set by the claim, which no trigger touches.';

create index domain_operations_due_idx
  on public.domain_operations (next_attempt_at)
  where state = 'PROCESSING';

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
       or (o.state = 'PROCESSING' and o.next_attempt_at <= now())
    order by o.created_at
    limit least(greatest(coalesce(p_limit, 5), 1), 25)
    for update skip locked
  ),
  claimed as (
    update public.domain_operations o
    set state = 'PROCESSING',
        attempts = o.attempts + 1,
        next_attempt_at = now() + p_lease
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
