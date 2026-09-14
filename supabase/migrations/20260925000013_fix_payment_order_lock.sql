-- A verified payment could race the abandonment sweep and roll itself back.
--
-- `apply_payment_result` read the order with a plain SELECT. `expire_abandoned_
-- orders` takes the same row `for update skip locked` and, past the cutoff,
-- cancels it and releases its usage reservation. Interleave them and the
-- callback can read `PENDING_PAYMENT`, pass its `if order_row.status =
-- 'PENDING_PAYMENT'` guard, write PAID over the sweep's CANCELLED - and then
-- `commit_usage` raises P0008 because the reservation it names has already been
-- released. That raises out of the whole callback, so the payment_events dedup
-- row rolls back with it: the provider captured real money and the only record
-- of it is lost unless the provider redelivers.
--
-- Locking the order row before anything is written serialises the two: the sweep
-- and the callback now take the same lock, and whichever runs second sees the
-- other's committed state. A callback arriving after a cancel therefore reads
-- `CANCELLED` and takes the existing `order.paid_after_close` path, which is
-- exactly what that path is for.
--
-- The lock is taken before the dedup insert rather than after, so the duplicate
-- and first deliveries are serialised too - the loser then reads the committed
-- `payment_events` row and reports "already seen".
--
-- This is a corrected replacement, not an edit of a shipped migration.

drop function if exists public.apply_payment_result(
  text, text, text, text, integer, text, text, jsonb, text
);

create or replace function public.apply_payment_result(
  payment_provider_key text,
  reported_event_id text,
  reported_reference text,
  reported_outcome text,
  reported_amount_minor integer default null,
  reported_currency text default null,
  provider_event_type text default null,
  raw_payload jsonb default '{}'::jsonb,
  reported_transaction_id text default null
)
returns table (
  order_id uuid,
  order_status public.order_status,
  applied boolean,
  rejection_reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempt public.payment_attempts;
  order_row public.orders;
  event_row_id uuid;
  live_attempts integer;
  attempt_status public.payment_attempt_status;
begin
  if reported_outcome not in ('SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED') then
    raise exception 'Unsupported payment outcome' using errcode = '22023';
  end if;

  if reported_event_id is null or length(btrim(reported_event_id)) = 0 then
    raise exception 'A provider event id is required' using errcode = '22023';
  end if;

  if reported_reference is null or length(btrim(reported_reference)) = 0 then
    raise exception 'A provider reference is required' using errcode = '22023';
  end if;

  -- Locate the attempt first: the event row needs its workspace and order.
  select * into attempt
  from public.payment_attempts a
  where a.provider_key = payment_provider_key
    and a.provider_reference = reported_reference;

  -- Unknown reference is an exception, not a rejection: it usually means the
  -- callback is addressed to the wrong environment, and swallowing it would
  -- hide a real configuration error behind a 200.
  if attempt.id is null then
    raise exception 'No payment attempt matches that provider reference'
      using errcode = 'P0016';
  end if;

  -- Locked before anything is written, so a verified payment and the
  -- abandonment sweep cannot both decide this order's fate. The sweep takes the
  -- same row `for update skip locked`; whichever runs second sees the other's
  -- committed state. Without this the callback could commit a reservation the
  -- sweep had already released, and roll its own event row back with it.
  select * into order_row from public.orders o where o.id = attempt.order_id for update;

  -- Deduplicate before anything else. This index, not a check in application
  -- code that races itself, is what makes a provider retry safe.
  insert into public.payment_events (
    workspace_id, order_id, payment_attempt_id, provider_key,
    provider_event_id, event_type, payload
  )
  values (
    attempt.workspace_id, attempt.order_id, attempt.id, payment_provider_key,
    reported_event_id, provider_event_type, coalesce(raw_payload, '{}'::jsonb)
  )
  on conflict (provider_key, provider_event_id) do nothing
  returning id into event_row_id;

  -- Already seen. Report whatever the first delivery made of it, change nothing.
  if event_row_id is null then
    return query select order_row.id, order_row.status, false, null::text;
    return;
  end if;

  -- Requirement 16.4: reject a mismatched amount or currency rather than
  -- trusting the callback. The expected values come from our own row, which got
  -- them from the product.
  if reported_outcome = 'SUCCEEDED'
     and (
       reported_amount_minor is distinct from attempt.amount_minor
       or upper(btrim(coalesce(reported_currency, ''))) <> attempt.currency
     ) then
    update public.payment_events
    set rejection_reason = 'Reported amount or currency did not match the attempt'
    where id = event_row_id;

    return query
      select order_row.id, order_row.status, false,
             'Reported amount or currency did not match the attempt';
    return;
  end if;

  -- Record the attempt's own outcome. A failure or expiry is still history: the
  -- next attempt is a new row, not an edit of this one.
  attempt_status := reported_outcome::public.payment_attempt_status;

  update public.payment_attempts
  set status = attempt_status,
      provider_transaction_id = coalesce(
        reported_transaction_id, provider_transaction_id
      ),
      completed_at = case
        when attempt_status = 'SUCCEEDED'::public.payment_attempt_status then now()
        else completed_at
      end
  where id = attempt.id;

  update public.payment_events
  set processed_at = now()
  where id = event_row_id;

  if reported_outcome = 'SUCCEEDED' then
    -- Only an order still awaiting payment can be completed, and only once. A
    -- second SUCCEEDED delivery is caught by the dedup above, so this guard is
    -- the backstop rather than the primary control - and the row is locked, so
    -- the status it reads is current.
    if order_row.status = 'PENDING_PAYMENT' then
      update public.orders
      set status = 'PAID', paid_at = now()
      where id = order_row.id
      returning * into order_row;

      insert into public.order_status_history (
        workspace_id, order_id, from_status, to_status, reason
      )
      values (
        attempt.workspace_id, attempt.order_id, 'PENDING_PAYMENT', 'PAID',
        'Payment confirmed by ' || payment_provider_key
      );

      -- Committing, not releasing: the held slot finally counts against the
      -- monthly limit now that a real order came out of it.
      if order_row.usage_reservation_id is not null then
        perform public.commit_usage(
          order_row.usage_reservation_id, order_row.id::text
        );
      end if;

      -- Requirement 16.4: side effects are queued after the state is committed,
      -- never performed inline, so a slow email or a provider outage cannot
      -- delay or roll back a successful payment. The consumer is a later phase;
      -- writing the row now is what keeps the payment path correct meanwhile.
      insert into public.tenant_outbox_events (
        workspace_id, store_id, topic, payload, idempotency_key
      )
      values (
        attempt.workspace_id, attempt.store_id, 'order.paid',
        jsonb_build_object(
          'orderId', order_row.id::text,
          'storeId', attempt.store_id::text,
          'workspaceId', attempt.workspace_id::text,
          'providerKey', payment_provider_key,
          'amountMinor', order_row.total_minor,
          'currency', order_row.currency,
          'paidAt', order_row.paid_at
        ),
        'order.paid:' || order_row.id::text
      )
      on conflict (workspace_id, idempotency_key) do nothing;
    end if;

    -- The payment succeeded but this order is no longer awaiting one. Most
    -- likely it was swept as abandoned moments before the shopper finished.
    --
    -- The attempt row above records that money moved, but a row nobody looks at
    -- is not a safeguard. An operator event is what makes a refund possible
    -- instead of leaving the funds unexplained - the one outcome in this whole
    -- flow that a merchant cannot discover by reading their own dashboard.
    if order_row.status in ('CANCELLED', 'FAILED') then
      insert into public.tenant_outbox_events (
        workspace_id, store_id, topic, payload, idempotency_key
      )
      values (
        attempt.workspace_id, attempt.store_id, 'order.paid_after_close',
        jsonb_build_object(
          'orderId', order_row.id::text,
          'storeId', attempt.store_id::text,
          'workspaceId', attempt.workspace_id::text,
          'providerKey', payment_provider_key,
          'amountMinor', attempt.amount_minor,
          'currency', attempt.currency,
          'orderStatus', order_row.status::text,
          'providerReference', reported_reference
        ),
        'order.paid_after_close:' || order_row.id::text
      )
      on conflict (workspace_id, idempotency_key) do nothing;
    end if;

    return query select order_row.id, order_row.status, true, null::text;
    return;
  end if;

  -- FAILED is deliberately not terminal for the order. A declined card is a
  -- failed attempt, not a dead order: the shopper has to be able to try another
  -- provider, and the held slot stays reserved because the intent to buy has
  -- not gone away. Abandonment is what CANCELLED and EXPIRED below record.
  if reported_outcome = 'FAILED' then
    return query select order_row.id, order_row.status, true, null::text;
    return;
  end if;

  -- CANCELLED and EXPIRED only end the order when nothing else is still trying
  -- to pay for it.
  select count(*) into live_attempts
  from public.payment_attempts a
  where a.order_id = attempt.order_id
    and a.id <> attempt.id
    and a.status in ('CREATED', 'PENDING');

  if live_attempts > 0 or order_row.status <> 'PENDING_PAYMENT' then
    return query select order_row.id, order_row.status, true, null::text;
    return;
  end if;

  update public.orders
  set status = 'CANCELLED',
      cancelled_at = now()
  where id = order_row.id
  returning * into order_row;

  insert into public.order_status_history (
    workspace_id, order_id, from_status, to_status, reason
  )
  values (
    attempt.workspace_id, attempt.order_id, 'PENDING_PAYMENT', 'CANCELLED',
    case
      when reported_outcome = 'CANCELLED' then 'Payment cancelled by the shopper'
      else 'Payment attempt expired'
    end
  );

  -- The buy never completed, so the workspace gets its monthly allowance back.
  if order_row.usage_reservation_id is not null then
    perform public.release_usage(order_row.usage_reservation_id);
  end if;

  return query select order_row.id, order_row.status, true, null::text;
end;
$$;

revoke execute on function public.apply_payment_result(
  text, text, text, text, integer, text, text, jsonb, text
) from public, anon, authenticated;

grant execute on function public.apply_payment_result(
  text, text, text, text, integer, text, text, jsonb, text
) to service_role;
