-- Refunds.
--
-- A payment and a refund are different things and are recorded as such. A refund
-- has its own reference at the provider, its own lifecycle (a provider can accept
-- a refund and settle it days later), and a reason that has to survive for the
-- accountants. Folding it into `payment_attempts` would have meant a nullable
-- half of every column meaning something different depending on a `kind` flag.
--
-- Scope: full refunds. Partial refunds are a real feature and a real column - the
-- amount is stored rather than implied - but the order status enum has no
-- "partially refunded" state, so shipping partials now would mean shipping a
-- refund that the order cannot describe. The amount column is what makes adding
-- them a change of policy rather than a migration.

-- The provider's settlement id for a payment, which is what a refund is issued
-- against. Recorded when the payment result is applied rather than parsed out of
-- the raw payload at refund time: the payload is the provider's shape, and
-- reading it here would have made refunds depend on one provider's field names.
alter table public.payment_attempts
  add column provider_transaction_id text;

create type public.refund_status as enum (
  'PENDING',     -- recorded here, not yet accepted by the provider
  'PROCESSING',  -- the provider took it and has not settled
  'REFUNDED',
  'FAILED',
  'CANCELLED'
);

create table public.order_refunds (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  -- The payment being refunded. SET NULL rather than cascade: the refund is part
  -- of the order's financial history and must outlive the attempt row.
  payment_attempt_id uuid references public.payment_attempts (id) on delete set null,
  provider_key text not null,
  -- The provider's reference for the payment being refunded, kept so the refund
  -- records *which* payment it reverses and not only that one happened.
  provider_reference text,
  -- Ours, sent to the provider, so a retried request is recognisable on both
  -- sides. The provider's own id only exists once it has answered.
  refund_reference text not null,
  provider_refund_id text,
  -- The provider's settlement id for the original payment. SSLCommerz refunds
  -- against this rather than against the checkout reference we sent it.
  provider_transaction_id text,
  amount_minor integer not null,
  currency text not null,
  status public.refund_status not null default 'PENDING',
  reason text not null,
  -- What the order was before it became REFUND_PENDING, so a failed refund can
  -- put it back rather than leaving a paid order looking like a refund in flight.
  previous_order_status public.order_status not null,
  requested_by uuid references public.profiles (id) on delete set null,
  last_error text,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint order_refunds_amount_positive check (amount_minor > 0),
  constraint order_refunds_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint order_refunds_reason_required check (length(trim(reason)) > 0),
  constraint order_refunds_reference_unique unique (workspace_id, refund_reference)
);

create index order_refunds_order_idx on public.order_refunds (order_id, created_at desc);
create index order_refunds_workspace_idx on public.order_refunds (workspace_id, created_at desc);

-- One live refund per order. A failed or cancelled one is excluded so a merchant
-- can try again after the provider rejects it, and a refunded one is included so
-- a second full refund is impossible even under concurrency.
create unique index order_refunds_one_live_per_order
  on public.order_refunds (order_id)
  where status <> 'FAILED' and status <> 'CANCELLED';

create trigger order_refunds_set_updated_at
  before update on public.order_refunds
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- What a refund needs to know about the payment
-- ---------------------------------------------------------------------------

/**
 * The provider details behind an order's successful payment.
 */
create or replace function public.order_refund_context(target_order_id uuid)
returns table (
  payment_attempt_id uuid,
  provider_key text,
  provider_reference text,
  provider_transaction_id text,
  amount_minor integer,
  currency text
)
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  order_workspace uuid;
  attempt public.payment_attempts;
begin
  select o.workspace_id into order_workspace
  from public.orders o
  where o.id = target_order_id;

  if order_workspace is null then
    raise exception 'Unknown order' using errcode = 'P0016';
  end if;

  perform public.assert_usage_access(order_workspace);

  select * into attempt
  from public.payment_attempts a
  where a.order_id = target_order_id
    and a.status = 'SUCCEEDED'
  order by a.created_at desc
  limit 1;

  if attempt.id is null then
    raise exception 'That order has no successful payment to refund'
      using errcode = 'P0020';
  end if;

  return query
  select
    attempt.id,
    attempt.provider_key,
    attempt.provider_reference,
    attempt.provider_transaction_id,
    attempt.amount_minor,
    attempt.currency;
end;
$$;

-- ---------------------------------------------------------------------------
-- Requesting one
-- ---------------------------------------------------------------------------

/**
 * Records a full refund and puts the order into REFUND_PENDING.
 *
 * Two phases, like a payment: this holds the intent before the provider is
 * called, so a crash mid-call leaves a merchant with a record to look at rather
 * than a refund nobody can see.
 *
 * Callable by an ADMIN of the workspace, or by the service role - which is how
 * the server action reaches it, having checked the permission itself. A
 * signed-in caller is checked here as well, so the function is not a hole if it
 * is ever reached directly.
 */
create or replace function public.request_order_refund(
  target_order_id uuid,
  refund_reason text,
  requested_by uuid default null
)
returns public.order_refunds
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.orders;
  context record;
  created public.order_refunds;
  caller_role text := (select auth.role());
  reference text :=
    'RF' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20));
begin
  if caller_role = 'anon' then
    raise exception 'Not authorized to refund this order' using errcode = '42501';
  end if;

  select * into order_row from public.orders o where o.id = target_order_id;

  if order_row.id is null then
    raise exception 'Unknown order' using errcode = 'P0016';
  end if;

  if (select auth.uid()) is not null
     and not public.is_workspace_member(order_row.workspace_id, 'ADMIN') then
    raise exception 'Not authorized to refund this order' using errcode = '42501';
  end if;

  if refund_reason is null or length(trim(refund_reason)) = 0 then
    raise exception 'A refund needs a reason' using errcode = '22023';
  end if;

  if length(refund_reason) > 500 then
    raise exception 'That reason is too long' using errcode = '22023';
  end if;

  if order_row.paid_at is null then
    raise exception 'That order was never paid' using errcode = 'P0021';
  end if;

  -- The states a refund can start from. Not REFUND_PENDING (one is already in
  -- flight), and not REFUNDED (there is nothing left to refund).
  if order_row.status not in ('PAID', 'PROCESSING', 'COMPLETED') then
    raise exception 'An order in % cannot be refunded', order_row.status
      using errcode = 'P0022';
  end if;

  select * into context
  from public.order_refund_context(target_order_id);

  if context.provider_transaction_id is null then
    raise exception
      'The payment provider did not record a settlement id for this order, so it cannot be refunded automatically'
      using errcode = 'P0023';
  end if;

  insert into public.order_refunds (
    workspace_id, store_id, order_id, payment_attempt_id, provider_key,
    provider_reference, refund_reference, provider_transaction_id,
    amount_minor, currency, status, reason, previous_order_status, requested_by
  )
  values (
    order_row.workspace_id, order_row.store_id, order_row.id,
    context.payment_attempt_id, context.provider_key,
    context.provider_reference, reference, context.provider_transaction_id,
    -- The full amount. A partial refund would need a status the order enum does
    -- not have, so the amount is the order's rather than the caller's.
    context.amount_minor, context.currency,
    'PENDING', trim(refund_reason), order_row.status, requested_by
  )
  returning * into created;

  update public.orders
  set status = 'REFUND_PENDING'
  where id = order_row.id;

  insert into public.order_status_history (
    workspace_id, order_id, from_status, to_status, reason, changed_by
  )
  values (
    order_row.workspace_id, order_row.id, order_row.status, 'REFUND_PENDING',
    'Refund requested: ' || trim(refund_reason), requested_by
  );

  return created;
end;
$$;

-- ---------------------------------------------------------------------------
-- Settling one
-- ---------------------------------------------------------------------------

/**
 * Records what the provider did with a refund.
 *
 * A provider can answer `processing` and settle days later, so this is not a
 * success-only path: the order stays REFUND_PENDING until the money is actually
 * back with the shopper, and a failure restores the status the order had before
 * the refund was requested rather than leaving a paid order looking refunded.
 */
-- Parameters are prefixed for the same reason apply_payment_result's are: a
-- parameter named after a column makes the bare reference ambiguous, and plpgsql
-- resolves that by failing at call time rather than at creation.
create or replace function public.settle_order_refund(
  target_refund_id uuid,
  reported_refund_id text default null,
  reported_outcome text default null,
  reported_error text default null
)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  refund public.order_refunds;
  order_row public.orders;
  next_order_status public.order_status;
begin
  if reported_outcome not in ('REFUNDED', 'PROCESSING', 'FAILED') then
    raise exception 'Unsupported refund outcome' using errcode = '22023';
  end if;

  select * into refund
  from public.order_refunds r
  where r.id = target_refund_id
  for update;

  if refund.id is null then
    raise exception 'Unknown refund' using errcode = 'P0024';
  end if;

  if refund.status in ('REFUNDED', 'CANCELLED') then
    -- Terminal, and deliberately not re-applied: a provider redelivering the
    -- same result must not move the order again.
    select * into order_row from public.orders o where o.id = refund.order_id;
    return order_row;
  end if;

  update public.order_refunds
  set status = reported_outcome::public.refund_status,
      provider_refund_id = coalesce(
        reported_refund_id, order_refunds.provider_refund_id
      ),
      last_error = reported_error,
      completed_at = case
        when reported_outcome in ('REFUNDED', 'FAILED') then now()
        else order_refunds.completed_at
      end
  where id = refund.id;

  if reported_outcome = 'PROCESSING' then
    select * into order_row from public.orders o where o.id = refund.order_id;
    return order_row;
  end if;

  next_order_status := case
    when reported_outcome = 'REFUNDED' then 'REFUNDED'::public.order_status
    else refund.previous_order_status
  end;

  update public.orders
  set status = next_order_status
  where id = refund.order_id
    -- Only from REFUND_PENDING: if something else moved the order while the
    -- provider was deciding, that decision wins over this one.
    and status = 'REFUND_PENDING'
  returning * into order_row;

  if order_row.id is null then
    select * into order_row from public.orders o where o.id = refund.order_id;
    return order_row;
  end if;

  insert into public.order_status_history (
    workspace_id, order_id, from_status, to_status, reason
  )
  values (
    refund.workspace_id, refund.order_id, 'REFUND_PENDING', next_order_status,
    case
      when reported_outcome = 'REFUNDED' then 'Refund completed by ' || refund.provider_key
      else 'Refund failed: ' || coalesce(nullif(trim(reported_error), ''), 'no reason given')
    end
  );

  -- Queued, not performed inline: a refund that succeeded is worth telling the
  -- merchant about, and a notification failure must not undo it.
  if reported_outcome = 'REFUNDED' then
    insert into public.tenant_outbox_events (
      workspace_id, store_id, topic, payload, idempotency_key
    )
    values (
      refund.workspace_id, refund.store_id, 'order.refunded',
      jsonb_build_object(
        'orderId', refund.order_id::text,
        'refundId', refund.id::text,
        'storeId', refund.store_id::text,
        'amountMinor', refund.amount_minor,
        'currency', refund.currency,
        'providerKey', refund.provider_key
      ),
      'order.refunded:' || refund.id::text
    )
    on conflict (workspace_id, idempotency_key) do nothing;
  end if;

  return order_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

alter table public.order_refunds enable row level security;

-- Members read; nobody writes directly. Creating and settling a refund both go
-- through the functions above, because both have to move the order as well.
create policy "order_refunds_select_member"
  on public.order_refunds
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

revoke all on table public.order_refunds from anon, authenticated;
grant select on table public.order_refunds to authenticated;
grant all on table public.order_refunds to service_role;

revoke execute on function public.order_refund_context(uuid) from public, anon;
grant execute on function public.order_refund_context(uuid) to authenticated, service_role;

revoke execute on function public.request_order_refund(uuid, text, uuid) from public, anon;
grant execute on function public.request_order_refund(uuid, text, uuid) to authenticated, service_role;

revoke execute on function public.settle_order_refund(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.settle_order_refund(uuid, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- The payment function learns to record the settlement id
-- ---------------------------------------------------------------------------
-- The old signature is dropped first, and this is not tidiness: `create or
-- replace` with a different parameter list creates an *overload*, so both
-- versions exist and PostgREST cannot choose between them for an eight-argument
-- call. Every payment then fails with an ambiguity error rather than any
-- message about the function being wrong.
--
-- Dropping also drops the grants, which is why they are re-issued below.

drop function if exists public.apply_payment_result(
  text, text, text, text, integer, text, text, jsonb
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

  select * into order_row from public.orders o where o.id = attempt.order_id;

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
    -- the backstop rather than the primary control.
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
