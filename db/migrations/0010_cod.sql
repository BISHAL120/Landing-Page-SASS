-- FEAT-COD: Bangladesh COD-first checkout.
--
-- Adds per-store delivery/COD settings, COD order fields and server-side order
-- creation:
--   - store_settings: inside/outside-Dhaka charge, free-delivery threshold,
--     COD toggle, optional advance rule (none/delivery-charge/fixed/percent)
--     and the seller's bKash/Nagad personal numbers.
--   - orders: payment_method, delivery zone/address/charge, advance fields,
--     amount_due_minor and the PENDING_CONFIRMATION order status for COD.
--   - create_cod_order(): prices from the product/variant and store settings
--     (never from the caller), applies the same stock/availability and monthly
--     order-limit rules as create_order(), rejects reused TrxIDs across orders.
--   - verify_cod_advance(): ADMIN/OWNER-only, workspace-scoped advance
--     verification that reduces amount_due_minor only after verification and
--     records an order_status_history audit row.
--   - update_order_fulfillment(): allows a COD order in PENDING_CONFIRMATION
--     to move to PROCESSING/COMPLETED once its advance is not pending.

alter type public.order_status
  add value if not exists 'PENDING_CONFIRMATION' after 'PENDING_PAYMENT';

-- ---------------------------------------------------------------------------
-- Store delivery and COD settings
-- ---------------------------------------------------------------------------
alter table public."store_settings"
  add column "cod_enabled" boolean default false not null,
  add column "delivery_inside_dhaka_minor" integer default 0 not null,
  add column "delivery_outside_dhaka_minor" integer default 0 not null,
  add column "free_delivery_threshold_minor" integer,
  add column "cod_advance_type" text default 'NONE'::text not null,
  add column "cod_advance_fixed_minor" integer default 0 not null,
  add column "cod_advance_percent" integer default 0 not null,
  add column "cod_bkash_number" text,
  add column "cod_nagad_number" text;

alter table public."store_settings"
  add constraint "store_settings_cod_advance_type_check"
    check ("cod_advance_type" in ('NONE', 'DELIVERY_CHARGE', 'FIXED', 'PERCENT')),
  add constraint "store_settings_delivery_inside_dhaka_non_negative"
    check ("delivery_inside_dhaka_minor" >= 0),
  add constraint "store_settings_delivery_outside_dhaka_non_negative"
    check ("delivery_outside_dhaka_minor" >= 0),
  add constraint "store_settings_free_delivery_non_negative"
    check ("free_delivery_threshold_minor" is null or "free_delivery_threshold_minor" >= 0),
  add constraint "store_settings_cod_advance_fixed_non_negative"
    check ("cod_advance_fixed_minor" >= 0),
  add constraint "store_settings_cod_advance_percent_range"
    check ("cod_advance_percent" >= 0 and "cod_advance_percent" <= 100);

-- ---------------------------------------------------------------------------
-- COD order fields
-- ---------------------------------------------------------------------------
alter table public."orders"
  add column "payment_method" text default 'provider'::text not null,
  add column "delivery_zone" text,
  add column "delivery_address" text,
  add column "delivery_charge_minor" integer default 0 not null,
  add column "advance_minor" integer default 0 not null,
  add column "advance_status" text default 'NONE'::text not null,
  add column "advance_trx_id" text,
  add column "advance_sender" text,
  add column "advance_verified_at" timestamp with time zone,
  add column "advance_verified_by" uuid,
  add column "amount_due_minor" integer;

alter table public."orders"
  add constraint "orders_payment_method_check"
    check ("payment_method" in ('provider', 'cod')),
  add constraint "orders_delivery_zone_check"
    check ("delivery_zone" is null or "delivery_zone" in ('INSIDE_DHAKA', 'OUTSIDE_DHAKA')),
  add constraint "orders_delivery_charge_non_negative"
    check ("delivery_charge_minor" >= 0),
  add constraint "orders_advance_minor_non_negative"
    check ("advance_minor" >= 0),
  add constraint "orders_advance_status_check"
    check ("advance_status" in ('NONE', 'PENDING', 'VERIFIED')),
  add constraint "orders_amount_due_non_negative"
    check ("amount_due_minor" is null or "amount_due_minor" >= 0);

alter table public."orders"
  add constraint "orders_advance_verified_by_fkey"
    foreign key ("advance_verified_by") references public."profiles"("id") on delete set null;

-- Existing orders were all provider-paid and their due is their total.
update public."orders"
set "amount_due_minor" = "total_minor"
where "amount_due_minor" is null;

-- A customer transaction ID identifies one payment. Reusing it across orders
-- (any workspace) is rejected; advance_trx_id is null for non-advance orders
-- and Postgres unique indexes allow multiple NULLs, so only advance rows are
-- constrained.
create unique index "orders_advance_trx_id_unique"
  on public."orders" (lower(btrim("advance_trx_id")))
  where "advance_trx_id" is not null;

-- ---------------------------------------------------------------------------
-- Server-side COD order creation
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_cod_order(
  target_store_id uuid,
  order_quantity integer,
  customer_data jsonb,
  target_variant_id uuid DEFAULT NULL::uuid,
  idempotency_key text DEFAULT NULL::text,
  delivery_zone text DEFAULT NULL::text,
  delivery_address text DEFAULT NULL::text,
  advance_trx_id text DEFAULT NULL::text,
  advance_sender text DEFAULT NULL::text
)
 RETURNS public.orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  order_sequence integer;
  period_start timestamptz;
  store public.stores;
  settings public.store_settings;
  product public.products;
  variant public.product_variants;
  existing public.orders;
  shopper_email text;
  shopper_name text;
  shopper_phone text;
  shopper_notes text;
  shopper_address text;
  unit_price integer;
  variant_label text;
  customer_id uuid;
  reservation_id uuid;
  created public.orders;
  subtotal_amount integer;
  delivery_amount integer;
  advance_amount integer;
  total_before_advance integer;
  final_total integer;
  due_amount integer;
  advance_state text;
  advance_trx text;
  advance_sender_name text;
begin
  -- Same service-only boundary as create_order() after 0006 hardening: only
  -- the public checkout route (service actor) may create a COD order.
  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
  shopper_address := nullif(btrim(coalesce(delivery_address, '')), '');

  if length(shopper_email) > 320
     or shopper_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'A valid email address is required' using errcode = '22023';
  end if;

  if shopper_name is not null and length(shopper_name) > 200 then
    raise exception 'That name is too long' using errcode = '22023';
  end if;

  -- Cash on delivery has to be callable, so a Bangladeshi mobile number is
  -- required (the form normalises to +8801XXXXXXXXX; local 01XXXXXXXXX is also
  -- accepted for API callers).
  if shopper_phone is null
     or shopper_phone !~ '^(\+?8801|01)[3-9][0-9]{8}$' then
    raise exception 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX or +8801XXXXXXXXX).'
      using errcode = '22023';
  end if;

  if length(shopper_phone) > 40 then
    raise exception 'That phone number is too long' using errcode = '22023';
  end if;

  if shopper_notes is not null and length(shopper_notes) > 4000 then
    raise exception 'Those notes are too long' using errcode = '22023';
  end if;

  if delivery_zone is null
     or delivery_zone not in ('INSIDE_DHAKA', 'OUTSIDE_DHAKA') then
    raise exception 'Choose inside or outside Dhaka.' using errcode = '22023';
  end if;

  if shopper_address is null or length(shopper_address) < 3 then
    raise exception 'Enter a delivery address.' using errcode = '22023';
  end if;

  if length(shopper_address) > 500 then
    raise exception 'That delivery address is too long' using errcode = '22023';
  end if;

  -- ---------------------------------------------------------------------
  -- What is being bought
  -- ---------------------------------------------------------------------
  select * into store from public.stores s where s.id = target_store_id;

  if store.id is null or store.status <> 'PUBLISHED' then
    raise exception 'That store is not available' using errcode = 'P0013';
  end if;

  select * into settings
  from public.store_settings ss
  where ss.store_id = store.id and ss.workspace_id = store.workspace_id;

  if settings.store_id is null or not coalesce(settings.cod_enabled, false) then
    raise exception 'Cash on delivery is not available at this store'
      using errcode = 'P0024';
  end if;

  select * into product from public.products p where p.store_id = store.id;

  if product.id is null or product.availability <> 'AVAILABLE' then
    raise exception 'That product is not available for purchase'
      using errcode = 'P0014';
  end if;

  if target_variant_id is null then
    if exists (
      select 1
      from public.product_variants v
      where v.product_id = product.id
        and v.is_active
    ) then
      raise exception 'Choose an option' using errcode = 'P0015';
    end if;
  end if;

  -- Price comes from the database, never from the caller.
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

  -- Stock is checked but not decremented here, exactly like create_order().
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
  -- Delivery + advance, computed from the store's settings
  -- ---------------------------------------------------------------------
  subtotal_amount := unit_price * order_quantity;

  if settings.free_delivery_threshold_minor is not null
     and subtotal_amount >= settings.free_delivery_threshold_minor then
    delivery_amount := 0;
  elsif delivery_zone = 'INSIDE_DHAKA' then
    delivery_amount := greatest(coalesce(settings.delivery_inside_dhaka_minor, 0), 0);
  else
    delivery_amount := greatest(coalesce(settings.delivery_outside_dhaka_minor, 0), 0);
  end if;

  total_before_advance := subtotal_amount + delivery_amount;

  case coalesce(settings.cod_advance_type, 'NONE')
    when 'DELIVERY_CHARGE' then
      advance_amount := delivery_amount;
    when 'FIXED' then
      advance_amount := greatest(coalesce(settings.cod_advance_fixed_minor, 0), 0);
    when 'PERCENT' then
      advance_amount :=
        (total_before_advance
          * greatest(least(coalesce(settings.cod_advance_percent, 0), 100), 0)) / 100;
    else
      advance_amount := 0;
  end case;

  if advance_amount > total_before_advance then
    advance_amount := total_before_advance;
  end if;

  if advance_amount < 0 then
    advance_amount := 0;
  end if;

  -- ---------------------------------------------------------------------
  -- Hold the order slot (same monthly-limit semantics as create_order)
  -- ---------------------------------------------------------------------
  begin
    reservation_id := public.reserve_usage(
      store.workspace_id, 'orders.monthly', 1, idempotency_key
    );
  exception
    when sqlstate 'P0003' then
      perform public.expire_abandoned_orders();

      reservation_id := public.reserve_usage(
        store.workspace_id, 'orders.monthly', 1, idempotency_key,
        p_allow_overage => true
      );
  end;

  select
    c.used + c.reserved,
    c.period_start
  into order_sequence, period_start
  from public.usage_counters c
  where c.workspace_id = store.workspace_id
    and c.resource_key = 'orders.monthly'
    and c.period_start <= now()
    and c.period_end > now();

  -- Replay returns the order already created, before the TrxID uniqueness check
  -- (its own advance row is the match).
  select * into existing
  from public.orders o
  where o.workspace_id = store.workspace_id
    and o.idempotency_key = create_cod_order.idempotency_key;

  if existing.id is not null then
    return existing;
  end if;

  if advance_amount > 0 then
    advance_trx := nullif(btrim(coalesce(advance_trx_id, '')), '');
    advance_sender_name := nullif(btrim(coalesce(advance_sender, '')), '');

    if advance_trx is null or length(advance_trx) < 4 or length(advance_trx) > 120
       or advance_sender_name is null or length(advance_sender_name) > 200 then
      perform public.release_usage(reservation_id);
      raise exception 'Enter the advance payment transaction ID and sender number.'
        using errcode = 'P0026';
    end if;

    if exists (
      select 1
      from public.orders o
      where o.advance_trx_id is not null
        and lower(btrim(o.advance_trx_id)) = lower(advance_trx)
    ) then
      perform public.release_usage(reservation_id);
      raise exception 'That transaction ID has already been used'
        using errcode = 'P0025';
    end if;

    advance_state := 'PENDING';
    -- A pending advance does not reduce what the courier collects until the
    -- seller verifies the payment; then verify_cod_advance() moves due to
    -- final_total (total_minor).
    due_amount := total_before_advance;
  else
    advance_amount := 0;
    advance_trx := null;
    advance_sender_name := null;
    advance_state := 'NONE';
    due_amount := total_before_advance;
  end if;

  final_total := total_before_advance - advance_amount;

  begin
    insert into public.customers (workspace_id, email, name, phone)
    values (store.workspace_id, shopper_email, shopper_name, shopper_phone)
    on conflict (workspace_id, email_normalized) do update
      set name = coalesce(public.customers.name, excluded.name),
          phone = coalesce(public.customers.phone, excluded.phone)
    returning id into customer_id;

    insert into public.orders (
      workspace_id, store_id, customer_id, status, currency,
      subtotal_minor, total_minor,
      customer_email, customer_name, customer_phone, customer_notes,
      consent, usage_reservation_id, idempotency_key,
      order_sequence, period_start,
      payment_method, delivery_zone, delivery_address,
      delivery_charge_minor, advance_minor, advance_status,
      advance_trx_id, advance_sender, amount_due_minor
    )
    values (
      store.workspace_id, store.id, customer_id, 'PENDING_CONFIRMATION',
      product.currency,
      subtotal_amount, final_total,
      shopper_email, shopper_name, shopper_phone, shopper_notes,
      case when jsonb_typeof(customer_data -> 'consent') = 'object'
           then customer_data -> 'consent'
           else '{}'::jsonb
      end,
      reservation_id, create_cod_order.idempotency_key,
      order_sequence, period_start,
      'cod', delivery_zone, shopper_address,
      delivery_amount, advance_amount, advance_state,
      advance_trx, advance_sender_name, due_amount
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
      store.workspace_id, created.id, null, 'PENDING_CONFIRMATION',
      'Cash on delivery order placed'
    );

    update public.usage_reservations
    set resource_id = created.id::text
    where id = reservation_id;
  exception
    when unique_violation then
      select * into existing
      from public.orders o
      where o.workspace_id = store.workspace_id
        and o.idempotency_key = create_cod_order.idempotency_key;

      if existing.id is not null then
        return existing;
      end if;

      perform public.release_usage(reservation_id);

      if advance_trx is not null and exists (
        select 1
        from public.orders o
        where o.advance_trx_id is not null
          and lower(btrim(o.advance_trx_id)) = lower(advance_trx)
      ) then
        raise exception 'That transaction ID has already been used'
          using errcode = 'P0025';
      end if;

      raise;
    when others then
      perform public.release_usage(reservation_id);
      raise;
  end;

  return created;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Seller advance verification
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_cod_advance(target_order_id uuid)
 RETURNS public.orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  caller_id uuid := (select public.app_current_user_id());
  order_row public.orders;
begin
  if caller_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into order_row from public.orders o where o.id = target_order_id;

  if order_row.id is null then
    raise exception 'Unknown order' using errcode = 'P0016';
  end if;

  -- ADMIN and OWNER hold order.manage; STAFF holds only order.view.
  if not public.is_workspace_member(order_row.workspace_id, 'ADMIN') then
    raise exception 'Not authorized to verify this advance' using errcode = '42501';
  end if;

  if order_row.payment_method <> 'cod' then
    raise exception 'This order is not a cash on delivery order'
      using errcode = 'P0019';
  end if;

  if order_row.advance_status <> 'PENDING' then
    raise exception 'There is no pending advance on this order'
      using errcode = 'P0019';
  end if;

  update public.orders
  set advance_status = 'VERIFIED',
      advance_verified_at = now(),
      advance_verified_by = caller_id,
      amount_due_minor = total_minor
  where id = order_row.id
  returning * into order_row;

  -- Append-only audit row plus the order's own verified_by/at pair; the
  -- history table only accepts real status transitions, and verification does
  -- not change the order status.
  insert into public.platform_audit_log (
    actor_id, actor_email, action, target_type, target_id, details
  )
  values (
    caller_id,
    (select p.email from public.profiles p where p.id = caller_id),
    'order.cod_advance_verified',
    'order',
    order_row.id::text,
    jsonb_build_object(
      'workspaceId', order_row.workspace_id,
      'orderId', order_row.id,
      'trxId', order_row.advance_trx_id,
      'advanceMinor', order_row.advance_minor,
      'amountDueMinor', order_row.amount_due_minor,
      'totalMinor', order_row.total_minor
    )
  );

  return order_row;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Purchase conversion trigger bridge for user-actor COD confirmation
-- ---------------------------------------------------------------------------
-- Confirming a COD order stamps paid_at, which fires this trigger. The trigger
-- is SECURITY DEFINER but record_conversion_event() is service-only after the
-- 0006 hardening, so the trigger temporarily grants itself the service actor
-- claim for that call and restores the caller's claim afterwards (including on
-- error), leaving the transaction's RLS context unchanged for later statements.
CREATE OR REPLACE FUNCTION public.enqueue_purchase_conversion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  caller_actor text := public.app_current_actor();
begin
  if caller_actor <> 'service' then
    perform set_config('app.actor', 'service', true);
  end if;

  begin
    perform public.record_conversion_event(
      new.store_id,
      'PURCHASE',
      'SERVER',
      'purchase:' || new.public_id,
      coalesce(new.paid_at, now()),
      null,
      new.total_minor,
      new.currency,
      new.id,
      new.consent
    );
  exception
    when others then
      if caller_actor <> 'service' then
        perform set_config('app.actor', caller_actor, true);
      end if;
      raise;
  end;

  if caller_actor <> 'service' then
    perform set_config('app.actor', caller_actor, true);
  end if;

  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Fulfilment: allow confirmed COD orders to move forward
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_order_fulfillment(
  target_order_id uuid,
  next_status public.order_status,
  merchant_note text DEFAULT NULL::text
)
 RETURNS public.orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  caller_id uuid := (select public.app_current_user_id());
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
    or (order_row.status = 'PENDING_CONFIRMATION'
        and order_row.payment_method = 'cod'
        and order_row.advance_status in ('NONE', 'VERIFIED')
        and next_status in ('PROCESSING', 'COMPLETED'))
  ) then
    raise exception 'Cannot move an order from % to %',
      order_row.status, next_status
      using errcode = 'P0019';
  end if;

  previous_status := order_row.status;

  update public.orders
  set status = next_status,
      -- orders_paid_at_consistent requires PROCESSING/COMPLETED to carry a
      -- paid timestamp; confirming a COD order records that moment.
      paid_at = case
        when order_row.status = 'PENDING_CONFIRMATION'
             and order_row.payment_method = 'cod'
          then coalesce(paid_at, now())
        else paid_at
      end
  where id = order_row.id
  returning * into order_row;

  -- A confirmed COD order is a real sale, so its held monthly slot becomes
  -- committed (the online flow does the same when payment succeeds).
  if previous_status = 'PENDING_CONFIRMATION'
     and order_row.usage_reservation_id is not null then
    perform public.commit_usage(
      order_row.usage_reservation_id, order_row.id::text
    );
  end if;

  insert into public.order_status_history (
    workspace_id, order_id, from_status, to_status, reason, changed_by
  )
  values (
    order_row.workspace_id, order_row.id, previous_status, next_status,
    nullif(btrim(coalesce(merchant_note, '')), ''), caller_id
  );

  return order_row;
end;
$function$;
