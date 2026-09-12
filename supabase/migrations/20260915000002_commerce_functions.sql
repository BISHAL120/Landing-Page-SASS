-- Commerce functions: the write paths for orders and payments.
--
-- Every function here is SECURITY DEFINER with an empty search_path, and the
-- grants are deliberately split (see the bottom of 20260915000003_commerce_rls):
--
--   * The public-checkout functions are granted to service_role ONLY. An
--     anonymous shopper reaches them through the checkout route, which runs
--     with the service role and performs the Turnstile and rate-limit checks
--     that a database function cannot make for itself. Granting them to `anon`
--     would publish an order-creation endpoint on PostgREST that bypasses every
--     one of those checks.
--
--   * assert_usage_access() rejects the anon role outright, so an anon caller
--     could not complete a reservation even if a grant were added by mistake.
--     That is the second lock on the same door.
--
-- Error codes raised here, so the route layer can map them to problem+json
-- codes without string matching:
--
--   P0003  usage limit reached (raised by reserve_usage) -> ORDER_LIMIT_EXCEEDED
--   P0013  store is not available for purchase
--   P0014  product is not available / sold out
--   P0015  variant is not available
--   P0016  unknown order or payment reference
--   P0018  order is not awaiting payment
--   P0019  illegal status transition

-- ---------------------------------------------------------------------------
-- create_order
-- ---------------------------------------------------------------------------

create or replace function public.create_order(
  target_store_id uuid,
  order_quantity integer,
  customer_data jsonb,
  target_variant_id uuid default null,
  idempotency_key text default null
)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  store public.stores;
  product public.products;
  variant public.product_variants;
  existing public.orders;
  shopper_email text;
  shopper_name text;
  shopper_phone text;
  shopper_notes text;
  unit_price integer;
  variant_label text;
  customer_id uuid;
  reservation_id uuid;
  created public.orders;
begin
  -- ---------------------------------------------------------------------
  -- Input
  -- ---------------------------------------------------------------------
  if order_quantity is null or order_quantity < 1 or order_quantity > 100 then
    raise exception 'Order quantity must be between 1 and 100'
      using errcode = '22023';
  end if;

  if idempotency_key is null or length(btrim(idempotency_key)) = 0 then
    raise exception 'An idempotency key is required' using errcode = '22023';
  end if;

  if customer_data is null or jsonb_typeof(customer_data) <> 'object' then
    raise exception 'Customer details are required' using errcode = '22023';
  end if;

  shopper_email := btrim(coalesce(customer_data ->> 'email', ''));
  shopper_name := nullif(btrim(coalesce(customer_data ->> 'name', '')), '');
  shopper_phone := nullif(btrim(coalesce(customer_data ->> 'phone', '')), '');
  shopper_notes := nullif(btrim(coalesce(customer_data ->> 'notes', '')), '');

  -- Deliberately loose. The address is only a destination for a receipt; the
  -- strict format lives in the form, and rejecting an unusual but deliverable
  -- address at the database would lose a real sale.
  if length(shopper_email) > 320
     or shopper_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'A valid email address is required' using errcode = '22023';
  end if;

  if shopper_name is not null and length(shopper_name) > 200 then
    raise exception 'That name is too long' using errcode = '22023';
  end if;

  if shopper_phone is not null and length(shopper_phone) > 40 then
    raise exception 'That phone number is too long' using errcode = '22023';
  end if;

  if shopper_notes is not null and length(shopper_notes) > 4000 then
    raise exception 'Those notes are too long' using errcode = '22023';
  end if;

  -- ---------------------------------------------------------------------
  -- What is being bought
  -- ---------------------------------------------------------------------
  select * into store from public.stores s where s.id = target_store_id;

  -- A draft or unpublished store is not reachable by a shopper, so an order
  -- against one means the request did not come from where the UI thinks it
  -- did - or that the store was unpublished mid-checkout.
  if store.id is null or store.status <> 'PUBLISHED' then
    raise exception 'That store is not available' using errcode = 'P0013';
  end if;

  select * into product from public.products p where p.store_id = store.id;

  if product.id is null or product.availability <> 'AVAILABLE' then
    raise exception 'That product is not available for purchase'
      using errcode = 'P0014';
  end if;

  -- The price is read from the database, never from the caller. This is the
  -- line that makes the checkout trustworthy: a client may choose what to buy
  -- and how many, but not what it costs.
  if target_variant_id is not null then
    select * into variant
    from public.product_variants v
    where v.id = target_variant_id
      and v.product_id = product.id
      and v.is_active;

    if variant.id is null then
      raise exception 'That option is not available' using errcode = 'P0015';
    end if;

    unit_price := variant.price_minor;
    variant_label := variant.name;
  else
    unit_price := product.price_minor;
  end if;

  -- Availability is checked, but stock is deliberately NOT decremented here.
  -- Holding stock needs its own decision - reserve on checkout and leak a unit
  -- into every abandoned cart, or decrement on payment and oversell in between -
  -- and a half-implemented version silently does one of those two bad things.
  if product.track_inventory and not product.allow_backorder then
    if target_variant_id is not null then
      if variant.stock_quantity < order_quantity then
        raise exception 'That product is sold out' using errcode = 'P0014';
      end if;
    elsif product.stock_quantity < order_quantity then
      raise exception 'That product is sold out' using errcode = 'P0014';
    end if;
  end if;

  -- ---------------------------------------------------------------------
  -- Hold the order slot
  -- ---------------------------------------------------------------------
  -- Requirement 8.4: concurrent checkouts must not walk past the monthly limit
  -- together. The slot is held now and only committed once the order is
  -- actually paid. reserve_usage() raises P0003 when the limit is reached, and
  -- serialises callers that share an idempotency key.
  reservation_id := public.reserve_usage(
    store.workspace_id, 'orders.monthly', 1, idempotency_key
  );

  -- Replayed after the reservation rather than before it. Two concurrent
  -- requests carrying the same key both pass an earlier check; only the one
  -- that takes the lock second can see that the order already exists, because
  -- by then the first has committed.
  select * into existing
  from public.orders o
  where o.workspace_id = store.workspace_id
    and o.idempotency_key = create_order.idempotency_key;

  if existing.id is not null then
    return existing;
  end if;

  begin
    insert into public.customers (workspace_id, email, name, phone)
    values (store.workspace_id, shopper_email, shopper_name, shopper_phone)
    on conflict (workspace_id, email_normalized) do update
      -- Fill in details we did not have; never overwrite what a merchant or an
      -- earlier order already established.
      set name = coalesce(public.customers.name, excluded.name),
          phone = coalesce(public.customers.phone, excluded.phone)
    returning id into customer_id;

    insert into public.orders (
      workspace_id, store_id, customer_id, status, currency,
      subtotal_minor, total_minor,
      customer_email, customer_name, customer_phone, customer_notes,
      consent, usage_reservation_id, idempotency_key
    )
    values (
      store.workspace_id, store.id, customer_id, 'PENDING_PAYMENT', product.currency,
      unit_price * order_quantity, unit_price * order_quantity,
      shopper_email, shopper_name, shopper_phone, shopper_notes,
      case when jsonb_typeof(customer_data -> 'consent') = 'object'
           then customer_data -> 'consent'
           else '{}'::jsonb
      end,
      reservation_id, create_order.idempotency_key
    )
    returning * into created;

    insert into public.order_items (
      workspace_id, order_id, store_id, product_id, variant_id,
      title, variant_label, quantity, unit_price_minor, line_total_minor, currency
    )
    values (
      store.workspace_id, created.id, store.id, product.id, target_variant_id,
      product.title, variant_label, order_quantity, unit_price,
      unit_price * order_quantity, product.currency
    );

    insert into public.order_status_history (
      workspace_id, order_id, from_status, to_status, reason
    )
    values (
      store.workspace_id, created.id, null, 'PENDING_PAYMENT',
      'Order created at checkout'
    );

    -- Ties the held capacity to the order it is holding it for, so an operator
    -- reading usage_reservations can tell what a slot is waiting on.
    update public.usage_reservations
    set resource_id = created.id::text
    where id = reservation_id;
  exception
    when unique_violation then
      -- Another request carrying this key committed while this one waited.
      -- Return its order and leave its reservation alone: releasing here would
      -- drop the winner's hold.
      select * into existing
      from public.orders o
      where o.workspace_id = store.workspace_id
        and o.idempotency_key = create_order.idempotency_key;

      if existing.id is not null then
        return existing;
      end if;

      perform public.release_usage(reservation_id);
      raise;
    when others then
      -- Nothing was written, so give the slot back rather than letting a failed
      -- checkout consume a workspace's monthly allowance.
      perform public.release_usage(reservation_id);
      raise;
  end;

  return created;
end;
$$;

-- ---------------------------------------------------------------------------
-- create_payment_attempt
-- ---------------------------------------------------------------------------

create or replace function public.create_payment_attempt(
  target_order_id uuid,
  payment_provider_key text,
  attempt_idempotency_key text,
  payment_return_url text default null,
  payment_cancel_url text default null,
  attempt_expires_at timestamptz default null
)
returns public.payment_attempts
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.orders;
  existing public.payment_attempts;
  created public.payment_attempts;
begin
  if payment_provider_key is null
     or payment_provider_key !~ '^[a-z][a-z0-9_]{1,39}$' then
    raise exception 'Unknown payment provider' using errcode = '22023';
  end if;

  if attempt_idempotency_key is null
     or length(btrim(attempt_idempotency_key)) = 0 then
    raise exception 'An idempotency key is required' using errcode = '22023';
  end if;

  select * into order_row from public.orders o where o.id = target_order_id;

  if order_row.id is null then
    raise exception 'Unknown order' using errcode = 'P0016';
  end if;

  -- Checked before the status guard so a retry of an already-created attempt
  -- returns that attempt instead of failing.
  select * into existing
  from public.payment_attempts a
  where a.workspace_id = order_row.workspace_id
    and a.idempotency_key = attempt_idempotency_key;

  if existing.id is not null then
    return existing;
  end if;

  -- The guard that stops a shopper being charged twice: an order that was
  -- already paid, or cancelled, cannot start a new attempt.
  if order_row.status <> 'PENDING_PAYMENT' then
    raise exception 'This order is not awaiting payment'
      using errcode = 'P0018';
  end if;

  insert into public.payment_attempts (
    workspace_id, store_id, order_id, provider_key, status,
    amount_minor, currency, return_url, cancel_url,
    idempotency_key, expires_at
  )
  values (
    order_row.workspace_id, order_row.store_id, order_row.id,
    payment_provider_key, 'CREATED',
    -- Copied from the order, which got it from the product. A caller cannot
    -- influence the amount at any point in this chain.
    order_row.total_minor, order_row.currency,
    payment_return_url, payment_cancel_url,
    attempt_idempotency_key, attempt_expires_at
  )
  returning * into created;

  return created;
end;
$$;

-- Records the provider's own identifier once the provider has been called, and
-- moves the attempt to PENDING. Separate from creation because the reference
-- does not exist until the provider has answered.
create or replace function public.mark_payment_attempt_pending(
  target_attempt_id uuid,
  attempt_provider_reference text,
  attempt_metadata jsonb default '{}'::jsonb
)
returns public.payment_attempts
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempt public.payment_attempts;
begin
  if attempt_provider_reference is null
     or length(btrim(attempt_provider_reference)) = 0 then
    raise exception 'A provider reference is required' using errcode = '22023';
  end if;

  update public.payment_attempts a
  set provider_reference = attempt_provider_reference,
      status = 'PENDING',
      provider_metadata = coalesce(attempt_metadata, '{}'::jsonb)
  where a.id = target_attempt_id
    and a.status = 'CREATED'
  returning * into attempt;

  -- No row means either the attempt does not exist, or its reference was
  -- already recorded. Both are resolved below so a retried call is a no-op.
  if attempt.id is null then
    select * into attempt
    from public.payment_attempts a
    where a.id = target_attempt_id;

    if attempt.id is null then
      raise exception 'Unknown payment attempt' using errcode = 'P0016';
    end if;

    if attempt.provider_reference is distinct from attempt_provider_reference then
      raise exception 'This attempt already has a provider reference'
        using errcode = 'P0019';
    end if;
  end if;

  return attempt;
end;
$$;

-- ---------------------------------------------------------------------------
-- apply_payment_result
-- ---------------------------------------------------------------------------

-- The only path that can mark an order paid (requirement 16.4: payment is
-- confirmed by a verified server callback, never by a browser redirect).
--
-- Returns a row rather than raising on a mismatch, so the caller can
-- acknowledge the delivery and alert, instead of making the provider retry a
-- callback that will never be accepted.
-- Parameter names are prefixed deliberately. A parameter that matches a column
-- name makes every bare reference to it inside a query ambiguous, and plpgsql
-- resolves that by failing at call time with "column reference is ambiguous"
-- rather than at creation time - so it is a trap that only springs in
-- production. `reported_*` also says what these values are: the provider's
-- claims, to be checked against our own records, never a replacement for them.
create or replace function public.apply_payment_result(
  payment_provider_key text,
  reported_event_id text,
  reported_reference text,
  reported_outcome text,
  reported_amount_minor integer default null,
  reported_currency text default null,
  provider_event_type text default null,
  raw_payload jsonb default '{}'::jsonb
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

    -- Any other status means the order already moved on. The attempt is still
    -- recorded above, which is the honest outcome: the provider did take the
    -- money, and an operator needs to see that.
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

-- ---------------------------------------------------------------------------
-- update_order_fulfillment
-- ---------------------------------------------------------------------------

-- The one write a merchant may make to an order (requirement 15.4).
--
-- Scoped to the fulfilment subset on purpose. PAID is not settable here, and
-- cannot become so by accident: the status check rejects it, which is what keeps
-- "only a verified payment can mark an order paid" true for every caller.
create or replace function public.update_order_fulfillment(
  target_order_id uuid,
  next_status public.order_status,
  merchant_note text default null
)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  order_row public.orders;
  previous_status public.order_status;
begin
  if caller_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into order_row from public.orders o where o.id = target_order_id;

  if order_row.id is null then
    raise exception 'Unknown order' using errcode = 'P0016';
  end if;

  -- ADMIN and OWNER hold order.manage; STAFF holds only order.view
  -- (see lib/permissions.ts).
  if not public.is_workspace_member(order_row.workspace_id, 'ADMIN') then
    raise exception 'Not authorized to update this order' using errcode = '42501';
  end if;

  if next_status not in ('PROCESSING', 'COMPLETED') then
    raise exception 'Only the fulfilment status can be set here'
      using errcode = 'P0019',
      hint = 'PAID is set by a verified payment. Refunds are not supported yet.';
  end if;

  if not (
       (order_row.status = 'PAID' and next_status in ('PROCESSING', 'COMPLETED'))
    or (order_row.status = 'PROCESSING' and next_status = 'COMPLETED')
  ) then
    raise exception 'Cannot move an order from % to %',
      order_row.status, next_status
      using errcode = 'P0019';
  end if;

  previous_status := order_row.status;

  update public.orders
  set status = next_status
  where id = order_row.id
  returning * into order_row;

  insert into public.order_status_history (
    workspace_id, order_id, from_status, to_status, reason, changed_by
  )
  values (
    order_row.workspace_id, order_row.id, previous_status, next_status,
    nullif(btrim(coalesce(merchant_note, '')), ''), caller_id
  );

  return order_row;
end;
$$;
