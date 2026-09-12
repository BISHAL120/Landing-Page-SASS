-- Patches to the order functions, on top of
-- 20260916000001_billing_and_order_lifecycle.sql.
--
-- Both changes exist because an order can now be cancelled while a payment for it
-- is still travelling:
--
-- 1. `create_order` sweeps abandoned orders before refusing one for hitting the
--    monthly limit. Without it the sweep only helps a merchant who happens to
--    have a scheduled job configured, and the moment it matters most - the limit
--    being reached - the slot is still held by a cart nobody finished.
--
-- 2. `apply_payment_result` emits an operator event when a payment succeeds for
--    an order that is no longer awaiting payment. That is the one outcome a
--    merchant cannot see in their own dashboard, and it means money was taken for
--    something that will not be fulfilled.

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
  begin
    reservation_id := public.reserve_usage(
      store.workspace_id, 'orders.monthly', 1, idempotency_key
    );
  exception
    when sqlstate 'P0003' then
      -- The monthly limit is reached. Before refusing this order, clear out the
      -- holds that can no longer be paid: an abandoned checkout reserves a slot
      -- and never gives it back, so without this a merchant's allowance shrinks
      -- with every cart that is walked away from and they have no way to reclaim
      -- it.
      perform public.expire_abandoned_orders();

      -- Retried once, and only once. If the limit is genuinely reached this
      -- raises P0003 exactly as it would have the first time.
      reservation_id := public.reserve_usage(
        store.workspace_id, 'orders.monthly', 1, idempotency_key
      );
  end;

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
