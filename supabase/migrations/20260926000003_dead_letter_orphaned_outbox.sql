-- Dead-letters outbox events that were claimed and then never settled.
--
-- `claim_outbox_events` takes a lease by marking a row PROCESSING with
-- `available_at = now() + lease`, which is what brings a crashed drain's work
-- back. The lease returns the row, but only while it still has attempts left:
-- the claim also requires `attempts < outbox_max_attempts()`, and the transition
-- to DEAD_LETTER lives in `settle_outbox_event` - which is only reached when the
-- outcome of an attempt is recorded.
--
-- So a row that spends its fifth attempt and is then never settled - the process
-- died between the claim and the settle, or the settle itself failed - is stuck
-- in PROCESSING with an expired lease, forever: too exhausted to be claimed
-- again, never dead-lettered, and counted as "queued" by the health probe, which
-- makes a notification nobody will ever receive look like work in progress. That
-- is not hypothetical: three `order.paid` rows reached it in testing.
--
-- The sweep closes the hole from the outside, where the decision can be made from
-- state that cannot go stale: a row whose lease lapsed long ago and whose attempts
-- are spent is an orphan, and an operator can see it, requeue it, or ignore it.

-- How long past the lease expiry a stranded row has to be before it is written
-- off. The lease is five minutes; the grace exists so an attempt that is merely
-- slow - a delivery running past its own lease - is not yanked out from under the
-- consumer that is still working on it.
create or replace function public.dead_letter_orphaned_outbox_events(
  p_grace interval default interval '1 hour'
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  written_off integer;
begin
  update public.tenant_outbox_events e
  set status = 'DEAD_LETTER',
      -- Only when it has nothing to say: an error recorded by an earlier attempt
      -- is more useful to an operator than this message.
      last_error = coalesce(e.last_error, 'Its lease expired after the final attempt')
  where e.status = 'PROCESSING'
    and e.attempts >= public.outbox_max_attempts()
    and e.available_at <= now() - p_grace;

  get diagnostics written_off = row_count;

  return written_off;
end;
$$;

revoke execute on function public.dead_letter_orphaned_outbox_events(interval)
  from public, anon, authenticated;
grant execute on function public.dead_letter_orphaned_outbox_events(interval)
  to service_role;
