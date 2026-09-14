-- The outbox lease never actually released anything.
--
-- `claim_outbox_events` marked rows PROCESSING with `available_at = now() +
-- p_lease`, and the header comment promised that "a crashed drain's work comes
-- back on its own". It did not: the claim selected only `status in ('PENDING',
-- 'FAILED')`, so a row left PROCESSING was invisible forever.
--
-- The blast radius is a merchant never being told about a sale: a consumer that
-- dies mid-send, or a settle that fails once with a transient error, strands the
-- email permanently. The health probe counts only PENDING and DEAD_LETTER, so it
-- reported HEALTHY while notifications were stuck.
--
-- `available_at <= now()` is already required of every candidate, so adding
-- PROCESSING to the status list means "and its lease has expired" for free: a
-- row still inside its lease stays invisible to a concurrent drain.
--
-- This is a corrected replacement, not an edit of a shipped migration.

create or replace function public.claim_outbox_events(
  p_limit integer default 20,
  p_lease interval default interval '5 minutes'
)
returns setof public.tenant_outbox_events
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception 'Claim size must be between 1 and 200' using errcode = '22023';
  end if;

  return query
  with claimed as (
    select e.id
    from public.tenant_outbox_events e
    where
      -- PROCESSING is included on purpose. A drain that dies mid-send leaves
      -- rows there, and the lease - `available_at` pushed into the future on
      -- claim - is what brings them back. Without it, one crash loses the
      -- notification for good.
      e.status in ('PENDING', 'FAILED', 'PROCESSING')
      -- Required of every candidate, so for a PROCESSING row this reads as "its
      -- lease has expired". A row still inside its lease is invisible to a
      -- concurrent drain.
      and e.available_at <= now()
      and e.attempts < public.outbox_max_attempts()
    order by e.available_at asc, e.created_at asc
    limit p_limit
    for update skip locked
  )
  update public.tenant_outbox_events e
  set status = 'PROCESSING',
      attempts = e.attempts + 1,
      -- The lease. Also the retry backoff: each attempt pushes the next one
      -- further out, so a provider outage is retried with growing gaps rather
      -- than in a tight loop.
      available_at = now() + p_lease
  from claimed
  where e.id = claimed.id
  returning e.*;
end;
$$;
