-- The outbox finally has a consumer.
--
-- `tenant_outbox_events` has been written since the first payment: `order.paid`,
-- `order.refunded`, `order.paid_after_close`. Nothing ever read it, so a merchant
-- was never told a sale happened. The rows were correct and the queue was real;
-- only the other end was missing.
--
-- Claiming is the interesting part. Two drains running at once - a scheduled call
-- overlapping a manual one - must not both send the same email, so a claim takes
-- rows with `for update skip locked` and marks them PROCESSING in the same
-- statement. Nothing else needs a lock: a row in PROCESSING is invisible to the
-- next claim until its lease expires.
--
-- A lease rather than a status, because a drain that dies mid-send would
-- otherwise leave its rows PROCESSING forever. `available_at` doubles as the
-- lease expiry, so a crashed drain's work comes back on its own.

-- How many delivery attempts before a row is set aside for an operator.
create or replace function public.outbox_max_attempts()
returns integer
language sql
immutable
as $$
  select 5;
$$;

/**
 * Takes up to `p_limit` pending events for delivery.
 *
 * Returns nothing when there is nothing to do, so a caller can tell "empty
 * queue" from "the drain is broken" - the mistake this whole feature exists to
 * stop repeating.
 */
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
    where e.status in ('PENDING', 'FAILED')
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

/**
 * Records the outcome of one delivery.
 *
 * A failure goes back to PENDING with the error attached, until the attempt
 * ceiling is reached and it becomes DEAD_LETTER - visible to an operator rather
 * than retried forever or dropped silently.
 */
create or replace function public.settle_outbox_event(
  p_event_id uuid,
  p_delivered boolean,
  p_error text default null
)
returns public.tenant_outbox_events
language plpgsql
security definer
set search_path = ''
as $$
declare
  event public.tenant_outbox_events;
begin
  update public.tenant_outbox_events e
  set status = case
        when p_delivered then 'DELIVERED'::public.outbox_event_status
        when e.attempts >= public.outbox_max_attempts()
          then 'DEAD_LETTER'::public.outbox_event_status
        else 'PENDING'::public.outbox_event_status
      end,
      last_error = case when p_delivered then null else left(p_error, 500) end,
      delivered_at = case when p_delivered then now() else null end,
      -- Backoff for the next attempt, so a failing consumer does not sit in a
      -- tight retry loop.
      available_at = case
        when p_delivered then e.available_at
        else now() + make_interval(secs => least(300, 15 * e.attempts))
      end
  where e.id = p_event_id
  returning * into event;

  if event.id is null then
    raise exception 'Unknown outbox event' using errcode = 'P0025';
  end if;

  return event;
end;
$$;

/**
 * Who to tell about something that happened in a workspace.
 *
 * OWNER and ADMIN only: STAFF can see orders but the notification carries the
 * money, and the permission catalogue already treats this as an administrative
 * concern. Verified addresses only - `profiles.email` mirrors `auth.users`.
 */
create or replace function public.workspace_notification_recipients(
  target_workspace_id uuid
)
returns table (email text, full_name text)
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  perform public.assert_usage_access(target_workspace_id);

  return query
  select p.email, p.full_name
  from public.workspace_memberships m
  join public.profiles p on p.id = m.user_id
  where m.workspace_id = target_workspace_id
    and m.status = 'ACTIVE'
    and p.status = 'ACTIVE'
    and m.role in ('OWNER', 'ADMIN');
end;
$$;

revoke execute on function public.outbox_max_attempts() from public, anon, authenticated;
grant execute on function public.outbox_max_attempts() to service_role;

revoke execute on function public.claim_outbox_events(integer, interval) from public, anon, authenticated;
grant execute on function public.claim_outbox_events(integer, interval) to service_role;

revoke execute on function public.settle_outbox_event(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.settle_outbox_event(uuid, boolean, text) to service_role;

revoke execute on function public.workspace_notification_recipients(uuid) from public, anon, authenticated;
grant execute on function public.workspace_notification_recipients(uuid) to service_role;
