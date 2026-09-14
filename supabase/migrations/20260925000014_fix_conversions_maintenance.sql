-- Two ways a conversion could be lost rather than retried.
--
-- 1. `prune_conversions` protected only PENDING deliveries from deletion. A
--    FAILED delivery is dead-lettered work awaiting an operator's requeue, so
--    deleting its event after 90 days made the requeue impossible and lost the
--    conversion permanently. Only an event whose delivery actually arrived is
--    safe to drop.
--
-- 2. `claim_conversion_deliveries` had no attempt ceiling, unlike the outbox
--    claim. A consumer that crashes after claiming (before settling) leaves the
--    row PENDING with its attempt already counted; on lease expiry it is claimed
--    again, so `attempts` climbs past the documented ceiling forever and the row
--    is never surfaced as dead-lettered. The ceiling is now enforced at claim
--    time, and a reaper moves rows that reached it without a recorded outcome to
--    FAILED, where an operator can see and requeue them.
--
-- These are corrected replacements, not edits of a shipped migration.

/**
 * Deletes recorded conversions past the retention window.
 *
 * Only events whose delivery is finished are removed. A PENDING delivery is work
 * not yet done; a FAILED one is work awaiting an operator. Deleting either would
 * silently drop a conversion that was still owed, and for FAILED it would take
 * the requeue with it.
 */
create or replace function public.prune_conversions(p_days integer default 90)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  delete from public.conversion_events e
  where e.received_at < now() - make_interval(days => greatest(coalesce(p_days, 90), 1))
    and not exists (
      select 1
      from public.conversion_deliveries d
      where d.conversion_event_id = e.id
        and d.status <> 'DELIVERED'
    );

  get diagnostics removed = row_count;

  return removed;
end;
$$;

/**
 * Claims a batch of due deliveries.
 *
 * Takes a lease by pushing `next_attempt_at` forward, so a consumer that dies
 * mid-delivery returns its rows rather than losing them. `attempts` is
 * incremented on claim, and the ceiling is enforced here so a crash loop cannot
 * push a row past it without it ever being dead-lettered.
 */
create or replace function public.claim_conversion_deliveries(p_limit integer default 20)
returns table (
  delivery_id uuid,
  conversion_event_id uuid,
  workspace_id uuid,
  store_id uuid,
  provider public.conversion_provider,
  attempts integer,
  name public.conversion_event_name,
  event_id text,
  occurred_at timestamptz,
  event_source_url text,
  value_minor integer,
  currency text,
  order_id uuid
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select d.id
    from public.conversion_deliveries d
    where d.status = 'PENDING'
      and d.next_attempt_at <= now()
      -- A row that has spent its attempts is left for
      -- `expire_dead_conversion_deliveries`, which dead-letters it. Claiming it
      -- again would inflate `attempts` without ever surfacing the failure.
      and d.attempts < public.conversion_delivery_max_attempts()
    order by d.next_attempt_at
    limit least(greatest(coalesce(p_limit, 20), 1), 100)
    for update skip locked
  ),
  claimed as (
    update public.conversion_deliveries d
    set attempts = d.attempts + 1,
        next_attempt_at = now() + interval '5 minutes'
    from due
    where d.id = due.id
    returning d.id, d.conversion_event_id, d.store_id, d.workspace_id, d.provider, d.attempts
  )
  select c.id, e.id, c.workspace_id, c.store_id, c.provider, c.attempts,
         e.name, e.event_id, e.occurred_at, e.event_source_url,
         e.value_minor, e.currency, e.order_id
  from claimed c
  join public.conversion_events e on e.id = c.conversion_event_id;
end;
$$;

/**
 * Dead-letters deliveries that reached the attempt ceiling without an outcome.
 *
 * Those are the rows a consumer claimed and then died on: their lease has
 * lapsed, but nothing settled them, so without this they would sit PENDING
 * forever - invisible to an operator, and now unclaimable once the ceiling is
 * enforced at claim time.
 */
create or replace function public.expire_dead_conversion_deliveries()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  expired integer;
begin
  update public.conversion_deliveries d
  set status = 'FAILED',
      last_error = coalesce(
        d.last_error,
        'Attempt ceiling reached without a recorded outcome'
      )
  where d.status = 'PENDING'
    and d.attempts >= public.conversion_delivery_max_attempts()
    and d.next_attempt_at <= now();

  get diagnostics expired = row_count;

  return expired;
end;
$$;

revoke execute on function public.expire_dead_conversion_deliveries()
  from public, anon, authenticated;
grant execute on function public.expire_dead_conversion_deliveries() to service_role;
