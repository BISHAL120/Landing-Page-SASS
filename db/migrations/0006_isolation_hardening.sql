-- Phase E2: restore the runtime privilege boundaries lost when Supabase role
-- grants/revokes were removed from the generated baseline, while staying
-- role-name agnostic (the deploy-time runtime role is granted table-wide
-- privileges). Column guards and service-only RPC guards are enforced from the
-- transaction-local app.actor claim; SECURITY DEFINER RPCs still work because
-- they execute as the table owner, which the guard functions explicitly allow.

-- ---------------------------------------------------------------------------
-- 1. Profile / workspace / store column protection
-- ---------------------------------------------------------------------------
-- Source grants restricted user updates to:
--   profiles   -> full_name, avatar_url
--   workspaces -> name, timezone
--   stores     -> name, locale, timezone
-- The runtime role has table-wide UPDATE, so enforce those bounds with
-- BEFORE UPDATE triggers that skip SECURITY DEFINER (owner) updates.

create or replace function public.enforce_tenant_column_guard()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if public.app_current_actor() is distinct from 'user' then
    return new;
  end if;

  if exists (
    select 1
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
    where c.oid = tg_relid and r.rolname = current_user
  ) then
    return new;
  end if;

  if tg_table_name = 'profiles' then
    if (to_jsonb(new) - 'full_name' - 'avatar_url' - 'updated_at')
       is distinct from
       (to_jsonb(old) - 'full_name' - 'avatar_url' - 'updated_at') then
      raise exception 'Only the display name and avatar can be changed on a profile'
        using errcode = '42501';
    end if;
  elsif tg_table_name = 'workspaces' then
    if (to_jsonb(new) - 'name' - 'timezone' - 'updated_at')
       is distinct from
       (to_jsonb(old) - 'name' - 'timezone' - 'updated_at') then
      raise exception 'Platform-controlled workspace fields cannot be changed directly'
        using errcode = '42501';
    end if;
  elsif tg_table_name = 'stores' then
    if (to_jsonb(new) - 'name' - 'locale' - 'timezone' - 'updated_at')
       is distinct from
       (to_jsonb(old) - 'name' - 'locale' - 'timezone' - 'updated_at') then
      raise exception 'Platform-controlled store fields cannot be changed directly'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists profiles_guard_user_update on public.profiles;
create trigger profiles_guard_user_update
  before update on public.profiles
  for each row execute function public.enforce_tenant_column_guard();

drop trigger if exists workspaces_guard_user_update on public.workspaces;
create trigger workspaces_guard_user_update
  before update on public.workspaces
  for each row execute function public.enforce_tenant_column_guard();

drop trigger if exists stores_guard_user_update on public.stores;
create trigger stores_guard_user_update
  before update on public.stores
  for each row execute function public.enforce_tenant_column_guard();

-- ---------------------------------------------------------------------------
-- 2. Product child tables are RPC-only for tenant actors
-- ---------------------------------------------------------------------------
-- The source granted only SELECT on product_images/variants/addons; writes go
-- through save_product(). Table-wide grants would otherwise let an ADMIN insert
-- or mutate rows directly (including cross-workspace product references).

create or replace function public.block_direct_product_child_writes()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if public.app_current_actor() is distinct from 'user' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if exists (
    select 1
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
    where c.oid = tg_relid and r.rolname = current_user
  ) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  raise exception 'Product children are written through save_product'
    using errcode = '42501';
end;
$function$;

drop trigger if exists product_images_block_direct on public.product_images;
create trigger product_images_block_direct
  before insert or update or delete on public.product_images
  for each row execute function public.block_direct_product_child_writes();

drop trigger if exists product_variants_block_direct on public.product_variants;
create trigger product_variants_block_direct
  before insert or update or delete on public.product_variants
  for each row execute function public.block_direct_product_child_writes();

drop trigger if exists product_addons_block_direct on public.product_addons;
create trigger product_addons_block_direct
  before insert or update or delete on public.product_addons
  for each row execute function public.block_direct_product_child_writes();

-- ---------------------------------------------------------------------------
-- 3. store_conversion_integrations: write-only token
-- ---------------------------------------------------------------------------
-- Drop the user SELECT policies; a direct client SELECT must return nothing.
-- Safe fields are read through the SECURITY DEFINER RPC below and the token
-- itself is only available to the service actor through
-- conversion_integration_secret().

drop policy if exists "store_conversion_integrations_select_member" on public.store_conversion_integrations;
drop policy if exists "store_conversion_integrations_select_admin" on public.store_conversion_integrations;

create or replace function public.get_store_conversion_integration(target_store_id uuid)
returns table (
  enabled boolean,
  pixel_id text,
  token_hint text,
  test_event_code text,
  last_verified_at timestamptz,
  last_verification_status text,
  last_verification_error text
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  target_workspace_id uuid;
begin
  select s.workspace_id into target_workspace_id
  from public.stores s
  where s.id = target_store_id;

  if target_workspace_id is null then
    raise exception 'Unknown store' using errcode = '22023';
  end if;

  if public.app_current_actor() = 'public' then
    raise exception 'Not allowed to read this integration' using errcode = '42501';
  end if;

  if (select public.app_current_user_id()) is not null
     and not public.is_workspace_member(target_workspace_id, 'STAFF')
     and not public.is_platform_admin() then
    raise exception 'Not allowed to read this integration' using errcode = '42501';
  end if;

  return query
  select i.enabled, i.pixel_id, i.token_hint, i.test_event_code,
         i.last_verified_at, i.last_verification_status, i.last_verification_error
  from public.store_conversion_integrations i
  where i.store_id = target_store_id
    and i.provider = 'META'
  limit 1;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 4. get_usage: bigint fallback (Phase E1 missed the no-counter branch)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_usage(target_workspace_id uuid, target_resource_key text)
 RETURNS TABLE(used bigint, reserved bigint, hard_limit bigint, remaining bigint, period_start timestamp with time zone, period_end timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  entitlement record;
begin
  -- SECURITY DEFINER bypasses RLS, so the tenant check must be explicit.
  perform public.assert_usage_access(target_workspace_id);

  return query
  select
    c.used,
    c.reserved,
    c.hard_limit,
    case
      when c.hard_limit is null then null
      else greatest(c.hard_limit - c.used - c.reserved, 0)
    end,
    c.period_start,
    c.period_end
  from public.usage_counters c
  where c.workspace_id = target_workspace_id
    and c.resource_key = target_resource_key
    and c.period_start <= now()
    and c.period_end > now()
  limit 1;

  if found then
    return;
  end if;

  -- No open counter. Fall back to the entitlement so the caller still sees the
  -- limit it will be held to, with zero consumption.
  select * into entitlement
  from public.get_entitlement(target_workspace_id, target_resource_key);

  if entitlement.granted is not true then
    return;
  end if;

  return query
  select
    0::bigint,
    0::bigint,
    case
      when entitlement.value is null then null
      when jsonb_typeof(entitlement.value) = 'number' then (entitlement.value)::bigint
      else null
    end,
    case
      when entitlement.value is null then null
      when jsonb_typeof(entitlement.value) = 'number' then (entitlement.value)::bigint
      else null
    end,
    date_trunc('month', now()),
    date_trunc('month', now()) + interval '1 month';
end;
$function$
;

-- ---------------------------------------------------------------------------
-- 5. Internal RPCs become service-only again
-- ---------------------------------------------------------------------------
-- Source migrations revoked EXECUTE on these from public/anon/authenticated
-- (or service-only helpers) and granted them to service_role. The runtime role
-- has EXECUTE on every function, so the same boundary is enforced here from
-- app.actor. SECURITY DEFINER nested calls from service paths keep the service
-- claim; operator-only functions check is_platform_admin() explicitly.

CREATE OR REPLACE FUNCTION public.create_order(target_store_id uuid, order_quantity integer, customer_data jsonb, target_variant_id uuid DEFAULT NULL::uuid, idempotency_key text DEFAULT NULL::text)
 RETURNS orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  order_sequence integer;
  period_start timestamptz;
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

  -- A product sold as options has to be bought as one of them.
  --
  -- Without this the base price is charged whenever no variant is named, and the
  -- base price is whatever the merchant set on the product - typically the
  -- lowest figure, since it is what the storefront advertises as "from". A
  -- shopper could pick the expensive option on the page and post no variant at
  -- all, paying the cheap one. The choice is theirs to make, so it is the
  -- server's to require.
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
      -- The monthly limit is reached. Before deciding anything, clear out the
      -- holds that can no longer be paid: an abandoned checkout reserves a slot
      -- and never gives it back, so without this a merchant's allowance shrinks
      -- with every cart that is walked away from and they have no way to reclaim
      -- it.
      perform public.expire_abandoned_orders();

      -- Then take the order anyway. A shopper who has decided to buy is not the
      -- person to punish for a limit the merchant hit, and refusing loses the
      -- sale *and* hides it. The slot is recorded over the limit and the order is
      -- withheld from the merchant until they upgrade.
      reservation_id := public.reserve_usage(
        store.workspace_id, 'orders.monthly', 1, idempotency_key,
        p_allow_overage => true
      );
  end;

  -- Where this order sits in its period, and which period it belongs to.
  --
  -- Read from the counter immediately after reserving, so it counts this order:
  -- `used` holds committed orders and `reserved` holds live ones, and a released
  -- order leaves neither - which is why a cancelled order frees its number for
  -- the next one rather than leaving a permanent gap.
  --
  -- Stamped rather than derived at read time because the read path cannot
  -- reproduce it: `row_number()` over a page of orders is not the same as the
  -- count of live orders in the period.
  select
    c.used + c.reserved,
    c.period_start
  into order_sequence, period_start
  from public.usage_counters c
  where c.workspace_id = store.workspace_id
    and c.resource_key = 'orders.monthly'
    and c.period_start <= now()
    and c.period_end > now();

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
      consent, usage_reservation_id, idempotency_key,
      order_sequence, period_start
    )
    values (
      store.workspace_id, store.id, customer_id, 'PENDING_PAYMENT', product.currency,
      unit_price * order_quantity, unit_price * order_quantity,
      shopper_email, shopper_name, shopper_phone, shopper_notes,
      case when jsonb_typeof(customer_data -> 'consent') = 'object'
           then customer_data -> 'consent'
           else '{}'::jsonb
      end,
      reservation_id, create_order.idempotency_key,
      order_sequence, period_start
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
$function$
;

CREATE OR REPLACE FUNCTION public.create_payment_attempt(target_order_id uuid, payment_provider_key text, attempt_idempotency_key text, payment_return_url text DEFAULT NULL::text, payment_cancel_url text DEFAULT NULL::text, attempt_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS payment_attempts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  order_row public.orders;
  existing public.payment_attempts;
  created public.payment_attempts;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.mark_payment_attempt_pending(target_attempt_id uuid, attempt_provider_reference text, attempt_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS payment_attempts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  attempt public.payment_attempts;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.apply_payment_result(payment_provider_key text, reported_event_id text, reported_reference text, reported_outcome text, reported_amount_minor integer DEFAULT NULL::integer, reported_currency text DEFAULT NULL::text, provider_event_type text DEFAULT NULL::text, raw_payload jsonb DEFAULT '{}'::jsonb, reported_transaction_id text DEFAULT NULL::text)
 RETURNS TABLE(order_id uuid, order_status order_status, applied boolean, rejection_reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  attempt public.payment_attempts;
  order_row public.orders;
  event_row_id uuid;
  live_attempts integer;
  attempt_status public.payment_attempt_status;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.settle_order_refund(target_refund_id uuid, reported_refund_id text DEFAULT NULL::text, reported_outcome text DEFAULT NULL::text, reported_error text DEFAULT NULL::text)
 RETURNS orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  refund public.order_refunds;
  order_row public.orders;
  next_order_status public.order_status;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.expire_abandoned_orders(p_older_than interval DEFAULT '24:00:00'::interval)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  candidate record;
  cancelled integer := 0;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  for candidate in
    select o.id, o.workspace_id, o.usage_reservation_id, r.state as reservation_state
    from public.orders o
    left join public.usage_reservations r on r.id = o.usage_reservation_id
    where o.status = 'PENDING_PAYMENT'
      and o.created_at < now() - p_older_than
    -- skip locked rather than waiting: a second sweep running concurrently
    -- should move on to the next order, not queue behind this one.
    for update of o skip locked
  loop
    update public.orders
    set status = 'CANCELLED',
        cancelled_at = now()
    where id = candidate.id;

    update public.payment_attempts
    set status = 'EXPIRED',
        completed_at = coalesce(completed_at, now())
    where order_id = candidate.id
      and status in ('CREATED', 'PENDING');

    insert into public.order_status_history (
      workspace_id, order_id, from_status, to_status, reason
    )
    values (
      candidate.workspace_id, candidate.id, 'PENDING_PAYMENT', 'CANCELLED',
      'Abandoned at checkout'
    );

    -- Only a held reservation can be released; releasing an already-released one
    -- raises, and a committed one belongs to an order that was paid.
    if candidate.reservation_state = 'RESERVED' then
      perform public.release_usage(candidate.usage_reservation_id);
    end if;

    cancelled := cancelled + 1;
  end loop;

  return cancelled;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.enforce_subscription_expiry()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  suspended integer := 0;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  update public.subscriptions s
  set status = 'SUSPENDED',
      suspended_at = now()
  where s.status in ('TRIALING', 'ACTIVE', 'PAST_DUE')
    and public.workspace_plan_is_paid(s.workspace_id)
    and s.current_period_end + public.subscription_grace_interval() < now();

  get diagnostics suspended = row_count;

  return suspended;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.apply_scheduled_plan_changes()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  applied integer := 0;
  due record;
  paid boolean;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  for due in
    select s.id, s.workspace_id, s.status, s.scheduled_plan_version_id, s.scheduled_interval
    from public.subscriptions s
    where s.scheduled_plan_version_id is not null
      and s.scheduled_change_at <= now()
    order by s.scheduled_change_at
    for update skip locked
  loop
    paid := exists (
      select 1
      from public.plan_price(due.scheduled_plan_version_id, coalesce(due.scheduled_interval, 'MONTHLY'))
      where amount_minor > 0
    );

    update public.subscriptions s
    set plan_version_id = due.scheduled_plan_version_id,
        billing_interval = coalesce(due.scheduled_interval, s.billing_interval),
        -- A move to a free plan is not a lapse: it is ACTIVE and, because
        -- `workspace_plan_is_paid` is false for it, its period never expires.
        --
        -- A move to a *paid* plan while already suspended stays suspended. The
        -- new period would otherwise be granted without payment, which turns
        -- "downgrade, wait for the sweep" into a way to keep a paid plan alive
        -- for nothing.
        status = case
          when not paid then 'ACTIVE'::public.subscription_status
          when due.status = 'SUSPENDED' then 'SUSPENDED'::public.subscription_status
          else 'ACTIVE'::public.subscription_status
        end,
        current_period_start = now(),
        current_period_end = now()
          + case
              when coalesce(due.scheduled_interval, s.billing_interval) = 'YEARLY'
                then make_interval(years => 1)
              else make_interval(months => 1)
            end,
        scheduled_plan_version_id = null,
        scheduled_change_at = null,
        scheduled_interval = null
    where s.id = due.id;

    perform public.refresh_workspace_limits(due.workspace_id);

    -- A move onto a paid plan needs the invoice to match it; a move to free
    -- leaves nothing to pay, so the open invoice for the period is cancelled
    -- rather than left for a merchant to pay by mistake.
    if paid then
      perform public.set_subscription_invoice(
        due.id,
        due.scheduled_plan_version_id,
        coalesce(due.scheduled_interval, 'MONTHLY'),
        (select s.current_period_start from public.subscriptions s where s.id = due.id),
        (select s.current_period_end from public.subscriptions s where s.id = due.id)
      );
    else
      perform public.void_open_subscription_invoice(due.id);
    end if;

    applied := applied + 1;
  end loop;

  return applied;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.ensure_renewal_invoices()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  candidate record;
  prepared integer := 0;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  for candidate in
    select sub.workspace_id
    from public.subscriptions sub
    where sub.status <> 'CANCELLED'
      and sub.cancelled_at is null
      and public.workspace_plan_is_paid(sub.workspace_id)
  loop
    if public.ensure_renewal_invoice(candidate.workspace_id) is not null then
      prepared := prepared + 1;
    end if;
  end loop;

  return prepared;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.ensure_renewal_invoice(target_workspace_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  subscription_row public.subscriptions;
  -- Prefixed so they cannot be mistaken for the same-named invoice columns,
  -- which plpgsql only resolves at execution time ("column reference is
  -- ambiguous") rather than when the function is created.
  v_period_start timestamptz;
  v_period_end timestamptz;
  existing_id uuid;
begin

  if public.app_current_actor() <> 'service'
     and not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select * into subscription_row
  from public.subscriptions s
  where s.workspace_id = target_workspace_id;

  if subscription_row.id is null then
    return null;
  end if;

  -- A cancelled subscription is not invoiced. `status` alone is not enough:
  -- cancellation is scheduled (`admin_cancel_subscription` records a date and
  -- leaves the status ACTIVE so access runs to the end of what was paid for), so
  -- the `cancelled_at` marker is the real signal.
  if subscription_row.status = 'CANCELLED'
     or subscription_row.cancelled_at is not null then
    return null;
  end if;

  -- A free plan has nothing to renew; the whole expiry feature turns on this.
  if not public.workspace_plan_is_paid(target_workspace_id) then
    return null;
  end if;

  v_period_start := greatest(coalesce(subscription_row.current_period_end, now()), now());
  v_period_end := v_period_start + case subscription_row.billing_interval
    when 'YEARLY' then interval '1 year'
    else interval '1 month'
  end;

  -- Any open invoice already counts, whatever its period: the anchor moves with
  -- `now()` while a subscription is in arrears, so an exact-instant lookup would
  -- miss the previous sweep's invoice and add another.
  select i.id into existing_id
  from public.subscription_invoices i
  where i.subscription_id = subscription_row.id
    and i.status = 'OPEN'
  order by i.period_start
  limit 1;

  if existing_id is not null then
    return existing_id;
  end if;

  return public.create_subscription_invoice(
    subscription_row.id, v_period_start, v_period_end
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.apply_platform_payment_result(payment_provider_key text, reported_event_id text, reported_reference text, reported_outcome text, reported_amount_minor integer, reported_currency text, provider_event_type text DEFAULT NULL::text, raw_payload jsonb DEFAULT '{}'::jsonb, reported_transaction_id text DEFAULT NULL::text)
 RETURNS TABLE(invoice_id uuid, applied boolean, rejection_reason text, subscription_status subscription_status)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  attempt_row public.platform_payment_attempts;
  event_id uuid;
  settled boolean := false;
  reason text;
  invoice_row public.subscription_invoices;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if reported_outcome not in ('SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED') then
    raise exception 'Unknown payment outcome: %', reported_outcome
      using errcode = '22023';
  end if;

  if reported_event_id is null or length(btrim(reported_event_id)) = 0 then
    raise exception 'A provider event id is required' using errcode = '22023';
  end if;

  -- The attempt is resolved first because the event ledger is per workspace, and
  -- an event for a reference we do not know has no workspace to belong to. It is
  -- reported rather than recorded: an unknown reference is a misconfigured
  -- deployment or a forged callback, and neither is improved by a row.
  select * into attempt_row
  from public.platform_payment_attempts a
  where a.provider_key = payment_provider_key
    and a.provider_reference = reported_reference
  for update;

  if attempt_row.id is null then
    return query select null::uuid, false, 'Unknown payment reference'::text,
      null::public.subscription_status;

    return;
  end if;

  -- The raw-callback ledger, and the dedup. A repeated IPN returns here with no
  -- row, and is answered without applying anything a second time.
  insert into public.platform_payment_events (
    workspace_id, attempt_id, provider_key, provider_event_id, event_type, payload
  )
  values (
    attempt_row.workspace_id,
    attempt_row.id,
    payment_provider_key,
    reported_event_id,
    provider_event_type,
    coalesce(raw_payload, '{}'::jsonb)
  )
  on conflict (provider_key, provider_event_id) do nothing
  returning id into event_id;

  if event_id is null then
    return query select attempt_row.invoice_id, false, 'This event was already applied'::text,
      (select s.status from public.subscriptions s
        join public.subscription_invoices i on i.subscription_id = s.id
        where i.id = attempt_row.invoice_id);

    return;
  end if;

  if attempt_row.status = 'SUCCEEDED' then
    return query select attempt_row.invoice_id, false, 'This payment was already applied'::text,
      (select s.status from public.subscriptions s
        join public.subscription_invoices i on i.subscription_id = s.id
        where i.id = attempt_row.invoice_id);

    return;
  end if;

  -- The figure check. A gateway that collected something other than the invoice
  -- total is not a payment for it, and applying it would give away a period for
  -- the wrong money.
  if reported_outcome = 'SUCCEEDED' then
    if reported_amount_minor is not null
      and reported_amount_minor <> attempt_row.amount_minor
    then
      reason := 'The reported amount does not match the invoice';

      update public.platform_payment_attempts a
      set status = 'FAILED',
          provider_metadata = coalesce(a.provider_metadata, '{}'::jsonb)
            || jsonb_build_object('rejection', reason),
          completed_at = now()
      where a.id = attempt_row.id;

      return query select attempt_row.invoice_id, false, reason,
        (select s.status from public.subscriptions s
          join public.subscription_invoices i on i.subscription_id = s.id
          where i.id = attempt_row.invoice_id);

      return;
    end if;

    if reported_currency is not null
      and upper(btrim(reported_currency)) <> attempt_row.currency
    then
      reason := 'The reported currency does not match the invoice';

      update public.platform_payment_attempts a
      set status = 'FAILED',
          provider_metadata = coalesce(a.provider_metadata, '{}'::jsonb)
            || jsonb_build_object('rejection', reason),
          completed_at = now()
      where a.id = attempt_row.id;

      return query select attempt_row.invoice_id, false, reason,
        (select s.status from public.subscriptions s
          join public.subscription_invoices i on i.subscription_id = s.id
          where i.id = attempt_row.invoice_id);

      return;
    end if;
  end if;

  if reported_outcome = 'SUCCEEDED' then
    update public.platform_payment_attempts a
    set status = 'SUCCEEDED',
        provider_transaction_id = reported_transaction_id,
        completed_at = now()
    where a.id = attempt_row.id;

    -- The one door money goes through.
    perform public.mark_invoice_paid(
      attempt_row.invoice_id,
      attempt_row.amount_minor,
      attempt_row.currency,
      reported_reference,
      'provider:' || payment_provider_key
    );

    settled := true;
  else
    update public.platform_payment_attempts a
    set status = reported_outcome::public.payment_attempt_status,
        provider_transaction_id = coalesce(reported_transaction_id, a.provider_transaction_id),
        completed_at = now()
    where a.id = attempt_row.id
      and a.status <> 'SUCCEEDED';
  end if;

  select * into invoice_row
  from public.subscription_invoices i where i.id = attempt_row.invoice_id;

  update public.platform_payment_events e
  set processed_at = now()
  where e.id = event_id;

  return query select
    attempt_row.invoice_id,
    settled,
    null::text,
    (select s.status from public.subscriptions s where s.id = invoice_row.subscription_id);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.record_storefront_events(target_hostname text, events jsonb, event_context jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  resolved record;
  consent_mode public.analytics_consent_mode;
  accepted integer;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if target_hostname is null or length(btrim(target_hostname)) = 0 then
    raise exception 'A hostname is required' using errcode = '22023';
  end if;

  if events is null or jsonb_typeof(events) <> 'array' then
    raise exception 'Events must be an array' using errcode = '22023';
  end if;

  -- Bounded so one caller cannot fill the table in a single request.
  if jsonb_array_length(events) > 25 then
    raise exception 'At most 25 events per request' using errcode = '22023';
  end if;

  -- The store is decided by the hostname the request arrived on - a storefront
  -- host resolves to its own store, and an app host resolves to nothing.
  select r.store_id, r.workspace_id into resolved
  from public.resolve_storefront(target_hostname) r
  limit 1;

  if resolved.store_id is null then
    return 0;
  end if;

  select ss.analytics_consent_mode into consent_mode
  from public.store_settings ss
  where ss.store_id = resolved.store_id;

  consent_mode := coalesce(consent_mode, 'OPTIONAL');

  insert into public.storefront_events (
    workspace_id,
    store_id,
    event_name,
    occurred_at,
    dedup_key,
    visitor_key,
    session_key,
    path,
    referrer_host,
    referrer_category,
    device_type,
    country_code,
    consent
  )
  select
    resolved.workspace_id,
    resolved.store_id,
    (e.value ->> 'name')::public.storefront_event_name,
    -- Clamped: a client clock is not evidence. Early values are pulled up to
    -- the retention floor and future ones down to now, so a wrong clock cannot
    -- write an event into a period that has already been reported on.
    greatest(
      least(
        public.reporting_safe_timestamptz(e.value ->> 'occurredAt', now()),
        now() + interval '5 minutes'
      ),
      now() - interval '7 days'
    ),
    e.value ->> 'dedupKey',
    event_context ->> 'visitorKey',
    nullif(left(coalesce(event_context ->> 'sessionKey', ''), 64), ''),
    coalesce(nullif(left(coalesce(e.value ->> 'path', ''), 2048), ''), '/'),
    nullif(left(coalesce(event_context ->> 'referrerHost', ''), 255), ''),
    public.reporting_referrer_category(event_context ->> 'referrerHost'),
    nullif(left(coalesce(event_context ->> 'deviceType', ''), 32), ''),
    nullif(upper(left(coalesce(event_context ->> 'countryCode', ''), 2)), ''),
    coalesce(event_context -> 'consent', '{}'::jsonb)
  from jsonb_array_elements(events) as e
  where
    -- An unknown name is dropped rather than raising: a new event type on the
    -- storefront must not start failing the ones already understood.
    (e.value ->> 'name') in ('PAGE_VIEW', 'VIEW_CONTENT', 'ADD_TO_CART', 'INITIATE_CHECKOUT')
    and length(coalesce(e.value ->> 'dedupKey', '')) between 8 and 128
    and length(coalesce(event_context ->> 'visitorKey', '')) between 8 and 64
    -- Consent is checked here, once, against the store's own setting. With
    -- REQUIRED and no grant the row is never written, which is the point of the
    -- setting and why the check cannot live in the browser.
    and (
      consent_mode = 'OPTIONAL'
      or lower(coalesce(event_context -> 'consent' ->> 'analytics', '')) = 'true'
    )
  on conflict (store_id, dedup_key) do nothing;

  get diagnostics accepted = row_count;

  return accepted;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.rebuild_report_daily(p_from date, p_to date)
 RETURNS TABLE(store_days integer, workspace_days integer, provider_days integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  store_rows integer := 0;
  workspace_rows integer := 0;
  provider_rows integer := 0;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'A valid date range is required' using errcode = '22023';
  end if;

  -- -------------------------------------------------------------------------
  -- Traffic, per store per day
  -- -------------------------------------------------------------------------
  insert into public.report_store_daily (
    store_id,
    workspace_id,
    day,
    page_views,
    visitors,
    product_views,
    add_to_cart,
    checkout_starts
  )
  select
    e.store_id,
    e.workspace_id,
    public.reporting_day(e.occurred_at) as day,
    count(*) filter (where e.event_name = 'PAGE_VIEW')::integer,
    -- Distinct within the day only: `visitor_key` is rotated daily, so a
    -- 30-day visitor count is the sum of daily uniques, not one person counted
    -- once. Known, deliberate, and the reason the figure is labelled per day.
    count(distinct e.visitor_key)::integer,
    count(*) filter (where e.event_name = 'VIEW_CONTENT')::integer,
    count(*) filter (where e.event_name = 'ADD_TO_CART')::integer,
    count(*) filter (where e.event_name = 'INITIATE_CHECKOUT')::integer
  from public.storefront_events e
  where public.reporting_day(e.occurred_at) between p_from and p_to
  group by e.store_id, e.workspace_id, public.reporting_day(e.occurred_at)
  on conflict (store_id, day) do update set
    page_views = excluded.page_views,
    visitors = excluded.visitors,
    product_views = excluded.product_views,
    add_to_cart = excluded.add_to_cart,
    checkout_starts = excluded.checkout_starts,
    rebuilt_at = now();

  get diagnostics store_rows = row_count;

  -- -------------------------------------------------------------------------
  -- Commerce, per store per day
  -- -------------------------------------------------------------------------
  -- Revenue is summed per currency first and only then collected into one jsonb
  -- map. Aggregating straight into `jsonb_object_agg` over individual orders
  -- would silently collapse every currency to its last order's total, which is
  -- the kind of wrong number nobody catches.
  insert into public.report_store_daily (
    store_id,
    workspace_id,
    day,
    paid_orders,
    refunded_orders,
    revenue_by_currency
  )
  select
    r.store_id,
    r.workspace_id,
    r.day,
    sum(r.paid_count)::integer,
    sum(r.refunded_count)::integer,
    coalesce(
      jsonb_object_agg(r.currency, r.total) filter (where r.total > 0),
      '{}'::jsonb
    )
  from (
    select
      o.store_id,
      o.workspace_id,
      public.reporting_day(o.paid_at) as day,
      o.currency,
      -- A refunded order keeps its paid_at (the constraint on `orders` says so),
      -- so "was it paid" is `paid_at is not null` and "is it still revenue" is
      -- the status. Counting paid orders either way would report money the
      -- merchant gave back.
      coalesce(
        sum(o.total_minor) filter (where o.status <> 'REFUNDED'),
        0
      )::bigint as total,
      count(*) filter (where o.status <> 'REFUNDED')::integer as paid_count,
      count(*) filter (where o.status = 'REFUNDED')::integer as refunded_count
    from public.orders o
    where o.paid_at is not null
      and public.reporting_day(o.paid_at) between p_from and p_to
    group by
      o.store_id,
      o.workspace_id,
      public.reporting_day(o.paid_at),
      o.currency
  ) r
  group by r.store_id, r.workspace_id, r.day
  on conflict (store_id, day) do update set
    paid_orders = excluded.paid_orders,
    refunded_orders = excluded.refunded_orders,
    revenue_by_currency = excluded.revenue_by_currency,
    rebuilt_at = now();

  -- -------------------------------------------------------------------------
  -- The workspace rollup, from the store rows that were just written
  -- -------------------------------------------------------------------------
  -- Rolled up from the store rows rather than from orders and events again, so
  -- the two levels cannot disagree. The cost is that a visitor who browsed two
  -- stores in one workspace is counted twice at the workspace level; the store
  -- figures, which are what a merchant acts on, are exact.
  insert into public.report_workspace_daily (
    workspace_id,
    day,
    page_views,
    visitors,
    product_views,
    add_to_cart,
    checkout_starts,
    paid_orders,
    refunded_orders,
    revenue_by_currency
  )
  select
    d.workspace_id,
    d.day,
    d.page_views,
    d.visitors,
    d.product_views,
    d.add_to_cart,
    d.checkout_starts,
    d.paid_orders,
    d.refunded_orders,
    coalesce(revenue.revenue_by_currency, '{}'::jsonb)
  from (
    select
      s.workspace_id,
      s.day,
      sum(s.page_views)::integer as page_views,
      sum(s.visitors)::integer as visitors,
      sum(s.product_views)::integer as product_views,
      sum(s.add_to_cart)::integer as add_to_cart,
      sum(s.checkout_starts)::integer as checkout_starts,
      sum(s.paid_orders)::integer as paid_orders,
      sum(s.refunded_orders)::integer as refunded_orders
    from public.report_store_daily s
    where s.day between p_from and p_to
    group by s.workspace_id, s.day
  ) d
  left join (
    -- Summed per currency across the workspace's stores, then collected into one
    -- map. Grouping by store here would emit one row per store and violate the
    -- `(workspace_id, day)` conflict target, aborting the rollup for every
    -- tenant; aggregating straight into `jsonb_object_agg` would raise a
    -- duplicate-key error whenever two stores traded in the same currency.
    select
      per_currency.workspace_id,
      per_currency.day,
      jsonb_object_agg(per_currency.currency, per_currency.total) as revenue_by_currency
    from (
      select
        s.workspace_id,
        s.day,
        entry.key as currency,
        sum(entry.value::bigint) as total
      from public.report_store_daily s
      cross join lateral jsonb_each_text(s.revenue_by_currency) as entry(key, value)
      where s.day between p_from and p_to
      group by s.workspace_id, s.day, entry.key
    ) per_currency
    group by per_currency.workspace_id, per_currency.day
  ) revenue
    on revenue.workspace_id = d.workspace_id and revenue.day = d.day
  on conflict (workspace_id, day) do update set
    page_views = excluded.page_views,
    visitors = excluded.visitors,
    product_views = excluded.product_views,
    add_to_cart = excluded.add_to_cart,
    checkout_starts = excluded.checkout_starts,
    paid_orders = excluded.paid_orders,
    refunded_orders = excluded.refunded_orders,
    revenue_by_currency = excluded.revenue_by_currency,
    rebuilt_at = now();

  get diagnostics workspace_rows = row_count;

  -- -------------------------------------------------------------------------
  -- Payment providers, platform-wide
  -- -------------------------------------------------------------------------
  insert into public.report_payment_provider_daily (
    provider_key,
    day,
    attempts,
    succeeded,
    failed,
    expired,
    amount_by_currency
  )
  select
    d.provider_key,
    d.day,
    d.attempts,
    d.succeeded,
    d.failed,
    d.expired,
    coalesce(a.amount_by_currency, '{}'::jsonb)
  from (
    select
      t.provider_key,
      t.day,
      sum(t.attempt_count)::integer as attempts,
      coalesce(sum(t.attempt_count) filter (where t.status = 'SUCCEEDED'), 0)::integer as succeeded,
      coalesce(sum(t.attempt_count) filter (where t.status = 'FAILED'), 0)::integer as failed,
      coalesce(
        sum(t.attempt_count) filter (where t.status in ('CANCELLED', 'EXPIRED')),
        0
      )::integer as expired
    from (
      select
        a.provider_key,
        public.reporting_day(a.created_at) as day,
        a.status,
        a.currency,
        count(*)::integer as attempt_count,
        sum(a.amount_minor)::bigint as amount
      from public.payment_attempts a
      where public.reporting_day(a.created_at) between p_from and p_to
      group by
        a.provider_key,
        public.reporting_day(a.created_at),
        a.status,
        a.currency
    ) t
    group by t.provider_key, t.day
  ) d
  left join (
    select
      a.provider_key,
      public.reporting_day(a.created_at) as day,
      jsonb_object_agg(a.currency, a.amount) as amount_by_currency
    from (
      select
        a.provider_key,
        a.created_at,
        a.currency,
        sum(a.amount_minor)::bigint as amount
      from public.payment_attempts a
      where a.status = 'SUCCEEDED'
        and public.reporting_day(a.created_at) between p_from and p_to
      group by a.provider_key, a.created_at, a.currency
    ) a
    group by a.provider_key, public.reporting_day(a.created_at)
  ) a
    on a.provider_key = d.provider_key and a.day = d.day
  on conflict (provider_key, day) do update set
    attempts = excluded.attempts,
    succeeded = excluded.succeeded,
    failed = excluded.failed,
    expired = excluded.expired,
    amount_by_currency = excluded.amount_by_currency,
    rebuilt_at = now();

  get diagnostics provider_rows = row_count;

  update public.report_checkpoints
  set last_day = p_to,
      last_run_at = now(),
      note = format('Rolled up %s to %s', p_from, p_to),
      updated_at = now()
  where name = 'reporting';

  return query select store_rows, workspace_rows, provider_rows;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.reconcile_reporting(p_from date, p_to date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  divergent integer;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'A valid date range is required' using errcode = '22023';
  end if;

  select count(*)::integer into divergent
  from (
    select s.store_id, s.day
    from public.report_store_daily s
    where s.day between p_from and p_to
      and (
        s.paid_orders <> (
          select count(*)::integer
          from public.orders o
          where o.store_id = s.store_id
            and o.paid_at is not null
            and o.status <> 'REFUNDED'
            and public.reporting_day(o.paid_at) = s.day
        )
        or s.refunded_orders <> (
          select count(*)::integer
          from public.orders o
          where o.store_id = s.store_id
            and o.paid_at is not null
            and o.status = 'REFUNDED'
            and public.reporting_day(o.paid_at) = s.day
        )
        or s.revenue_by_currency <> coalesce((
          select jsonb_object_agg(t.currency, t.total)
          from (
            select o.currency, sum(o.total_minor)::bigint as total
            from public.orders o
            where o.store_id = s.store_id
              and o.paid_at is not null
              and o.status <> 'REFUNDED'
              and public.reporting_day(o.paid_at) = s.day
            group by o.currency
            having sum(o.total_minor) > 0
          ) t
        ), '{}'::jsonb)
        -- Traffic can only be checked while the raw events still exist, so a day
        -- past the retention window is compared on commerce alone rather than
        -- reported as divergent for having been pruned.
        or (
          exists (
            select 1
            from public.storefront_events e
            where e.store_id = s.store_id
              and public.reporting_day(e.occurred_at) = s.day
          )
          and s.page_views <> (
            select count(*)::integer
            from public.storefront_events e
            where e.store_id = s.store_id
              and e.event_name = 'PAGE_VIEW'
              and public.reporting_day(e.occurred_at) = s.day
          )
        )
      )

    union all

    -- A day with orders that never got a projection row at all.
    select o.store_id, public.reporting_day(o.paid_at) as day
    from public.orders o
    where o.paid_at is not null
      and public.reporting_day(o.paid_at) between p_from and p_to
      and not exists (
        select 1
        from public.report_store_daily s
        where s.store_id = o.store_id
          and s.day = public.reporting_day(o.paid_at)
      )
    group by o.store_id, public.reporting_day(o.paid_at)
  ) divergences;

  update public.report_checkpoints
  set note = case
        when divergent = 0 then format('Reconciled %s to %s: no divergence', p_from, p_to)
        else format('Reconciled %s to %s: %s divergent day(s)', p_from, p_to, divergent)
      end,
      last_run_at = now(),
      updated_at = now()
  where name = 'reporting';

  return divergent;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.prune_reporting()
 RETURNS TABLE(events_deleted integer, store_days_deleted integer, workspace_days_deleted integer, provider_days_deleted integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  raw_cutoff timestamptz := now() - interval '30 days';
  aggregate_cutoff date := current_date - interval '12 months';
  deleted_events integer;
  deleted_store_days integer;
  deleted_workspace_days integer;
  deleted_provider_days integer;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  delete from public.storefront_events e where e.occurred_at < raw_cutoff;
  get diagnostics deleted_events = row_count;

  delete from public.report_store_daily s where s.day < aggregate_cutoff;
  get diagnostics deleted_store_days = row_count;

  delete from public.report_workspace_daily s where s.day < aggregate_cutoff;
  get diagnostics deleted_workspace_days = row_count;

  delete from public.report_payment_provider_daily s where s.day < aggregate_cutoff;
  get diagnostics deleted_provider_days = row_count;

  return query
    select deleted_events, deleted_store_days, deleted_workspace_days, deleted_provider_days;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.record_platform_alert(p_component text, p_severity text, p_detail text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  existing uuid;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_severity not in ('PAGE', 'TICKET') then
    raise exception 'Unknown alert severity' using errcode = '22023';
  end if;

  select a.id into existing
  from public.platform_alerts a
  where a.component = p_component
    and a.status = 'OPEN';

  if existing is null then
    insert into public.platform_alerts (component, severity, detail)
    values (p_component, p_severity, left(coalesce(p_detail, 'Unspecified'), 500));

    return 'OPENED';
  end if;

  update public.platform_alerts
  set detail = left(coalesce(p_detail, 'Unspecified'), 500),
      severity = p_severity,
      last_seen_at = now()
  where id = existing;

  return 'UPDATED';
end;
$function$
;

CREATE OR REPLACE FUNCTION public.resolve_platform_alert(p_component text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  affected integer;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  update public.platform_alerts
  set status = 'RESOLVED',
      resolved_at = now()
  where component = p_component
    and status = 'OPEN';

  get diagnostics affected = row_count;

  return case when affected > 0 then 'RESOLVED' else 'NONE' end;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.claim_outbox_events(p_limit integer DEFAULT 20, p_lease interval DEFAULT '00:05:00'::interval)
 RETURNS SETOF tenant_outbox_events
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.settle_outbox_event(p_event_id uuid, p_delivered boolean, p_error text DEFAULT NULL::text)
 RETURNS tenant_outbox_events
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  event public.tenant_outbox_events;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.dead_letter_orphaned_outbox_events(p_grace interval DEFAULT '01:00:00'::interval)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  written_off integer;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.claim_domain_operations(p_limit integer DEFAULT 5, p_lease interval DEFAULT '00:05:00'::interval)
 RETURNS TABLE(operation_id uuid, domain_id uuid, workspace_id uuid, kind text, attempts integer, hostname text, provider_reference text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.apply_domain_provisioning(target_domain_id uuid, p_provider_reference text, p_certificate_status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_certificate_status not in ('PENDING', 'ACTIVE', 'FAILED') then
    raise exception 'Unknown certificate status' using errcode = '22023';
  end if;

  update public.domains
  set provider_reference = coalesce(p_provider_reference, provider_reference),
      certificate_status = p_certificate_status,
      activated_at = case
        when p_certificate_status = 'ACTIVE' then coalesce(activated_at, now())
        else activated_at
      end,
      last_checked_at = now()
  where id = target_domain_id;

  if not found then
    raise exception 'Unknown domain' using errcode = '22023';
  end if;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.settle_domain_operation(p_operation_id uuid, p_state text, p_error text DEFAULT NULL::text, p_provider_reference text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_state not in ('PROCESSING', 'READY', 'FAILED') then
    raise exception 'Unknown operation state' using errcode = '22023';
  end if;

  update public.domain_operations
  set state = p_state,
      attempts = attempts + 1,
      last_error = case when p_error is null then last_error else left(p_error, 500) end,
      provider_reference = coalesce(p_provider_reference, provider_reference)
  where id = p_operation_id;

  if not found then
    raise exception 'Unknown operation' using errcode = '22023';
  end if;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.record_custom_domain_check(target_domain_id uuid, p_verified boolean, p_detail text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target public.domains;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select * into target from public.domains d where d.id = target_domain_id;

  if target.id is null then
    raise exception 'Unknown domain' using errcode = '22023';
  end if;

  -- Service-role callers have no `public.app_current_user_id()`; they are the server, which
  -- already checked membership and that the domain belongs to the store being
  -- configured. A session that somehow reaches this is still held to the
  -- predicate.
  if (select public.app_current_user_id()) is not null
     and not public.is_workspace_member(target.workspace_id, 'ADMIN') then
    raise exception 'Not allowed to manage this store''s domains' using errcode = '42501';
  end if;

  if target.type <> 'CUSTOM' then
    raise exception 'Only a custom domain can be verified' using errcode = '22023';
  end if;

  if p_verified then
    update public.domains
    set status = 'ACTIVE',
        verified_at = now(),
        activated_at = coalesce(activated_at, now()),
        last_checked_at = now(),
        last_error = null
    where id = target_domain_id;

    -- Ownership is proved, so the certificate is now the provider's job: the
    -- request is made claimable rather than closed. A request the worker has
    -- already picked up is left alone.
    update public.domain_operations
    set state = 'REQUESTED',
        last_error = null
    where domain_id = target_domain_id
      and kind = 'PROVISION'
      and state in ('REQUESTED', 'FAILED');
  else
    update public.domains
    set status = 'FAILED',
        last_checked_at = now(),
        last_error = left(coalesce(p_detail, 'Verification failed'), 300)
    where id = target_domain_id;
  end if;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.claim_conversion_deliveries(p_limit integer DEFAULT 20)
 RETURNS TABLE(delivery_id uuid, conversion_event_id uuid, workspace_id uuid, store_id uuid, provider conversion_provider, attempts integer, name conversion_event_name, event_id text, occurred_at timestamp with time zone, event_source_url text, value_minor integer, currency text, order_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.settle_conversion_delivery(p_delivery_id uuid, p_delivered boolean, p_error text DEFAULT NULL::text, p_response jsonb DEFAULT NULL::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_delivered then
    update public.conversion_deliveries
    set status = 'DELIVERED',
        delivered_at = now(),
        last_error = null,
        provider_response = p_response
    where id = p_delivery_id;

    return;
  end if;

  update public.conversion_deliveries
  set last_error = left(coalesce(p_error, 'Delivery failed'), 500),
      provider_response = coalesce(p_response, provider_response),
      status = case
        when attempts >= public.conversion_delivery_max_attempts()
          then 'FAILED'::public.conversion_delivery_status
        else 'PENDING'::public.conversion_delivery_status
      end,
      -- 30s, 60s, 120s, 240s, capped at an hour. Bounded so a long provider
      -- outage does not push the next attempt days out.
      next_attempt_at = case
        when attempts >= public.conversion_delivery_max_attempts() then next_attempt_at
        else now() + make_interval(
          secs => least(30 * power(2, greatest(attempts - 1, 0))::integer, 3600)
        )
      end
  where id = p_delivery_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.record_conversion_event(target_store_id uuid, p_name conversion_event_name, p_source conversion_event_source, p_event_id text, p_occurred_at timestamp with time zone, p_event_source_url text DEFAULT NULL::text, p_value_minor integer DEFAULT NULL::integer, p_currency text DEFAULT NULL::text, p_order_id uuid DEFAULT NULL::uuid, p_consent jsonb DEFAULT '{}'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target_workspace_id uuid;
  integration record;
  consent_mode public.analytics_consent_mode;
  resolved_event_id uuid;
  inserted boolean := false;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select s.workspace_id,
         coalesce(ss.analytics_consent_mode, 'OPTIONAL')
  into target_workspace_id, consent_mode
  from public.stores s
  left join public.store_settings ss on ss.store_id = s.id
  where s.id = target_store_id;

  if target_workspace_id is null then
    raise exception 'Unknown store' using errcode = '22023';
  end if;

  if length(coalesce(p_event_id, '')) < 8 then
    raise exception 'A conversion needs a stable event id' using errcode = '22023';
  end if;

  insert into public.conversion_events (
    workspace_id, store_id, name, source, event_id,
    occurred_at, event_source_url, value_minor, currency, order_id, consent
  )
  values (
    target_workspace_id, target_store_id, p_name, p_source, p_event_id,
    coalesce(p_occurred_at, now()), p_event_source_url, p_value_minor,
    p_currency, p_order_id, coalesce(p_consent, '{}'::jsonb)
  )
  on conflict (store_id, event_id) do nothing
  returning id into resolved_event_id;

  inserted := resolved_event_id is not null;

  if not inserted then
    select e.id into resolved_event_id
    from public.conversion_events e
    where e.store_id = target_store_id and e.event_id = p_event_id;

    -- The conversion is already recorded, so its delivery already exists (or
    -- was deliberately withheld). Nothing more to do.
    return resolved_event_id;
  end if;

  select i.enabled, i.pixel_id into integration
  from public.store_conversion_integrations i
  where i.store_id = target_store_id and i.provider = 'META';

  if coalesce(integration.enabled, false)
     and integration.pixel_id is not null
     and public.conversion_consent_allows(coalesce(p_consent, '{}'::jsonb), consent_mode)
  then
    insert into public.conversion_deliveries (
      conversion_event_id, workspace_id, store_id, provider
    )
    values (resolved_event_id, target_workspace_id, target_store_id, 'META')
    on conflict (conversion_event_id, provider) do nothing;
  end if;

  return resolved_event_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.prune_conversions(p_days integer DEFAULT 90)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  removed integer;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.expire_dead_conversion_deliveries()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  expired integer;
begin

  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.mark_invoice_paid(target_invoice_id uuid, reported_amount_minor integer, reported_currency text, reported_reference text, reported_source text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  invoice_row public.subscription_invoices;
begin

  if public.app_current_actor() <> 'service'
     and not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select * into invoice_row
  from public.subscription_invoices i
  where i.id = target_invoice_id
  for update;

  if invoice_row.id is null then
    raise exception 'Unknown invoice' using errcode = '22023';
  end if;

  if invoice_row.status = 'PAID' then
    return;
  end if;

  if invoice_row.status = 'VOID' then
    raise exception 'This invoice was voided' using errcode = '22023';
  end if;

  if reported_amount_minor is distinct from invoice_row.total_minor then
    raise exception 'The payment does not match the invoice total'
      using errcode = '22023';
  end if;

  if upper(btrim(coalesce(reported_currency, ''))) <> invoice_row.currency then
    raise exception 'The payment currency does not match the invoice'
      using errcode = '22023';
  end if;

  update public.subscription_invoices
  set status = 'PAID',
      paid_at = now(),
      paid_source = reported_source,
      paid_reference = nullif(btrim(coalesce(reported_reference, '')), '')
  where id = invoice_row.id;

  -- The period is extended to the invoice's end, never shortened: paying an old
  -- invoice must not move a live subscription backwards.
  --
  -- Paying for a new period is a renewal, so a scheduled cancellation is cleared
  -- with it — otherwise the row reads ACTIVE while still flagged cancelled. An
  -- operator who wants the subscription to stop renewing cancels it again.
  update public.subscriptions s
  set status = 'ACTIVE',
      suspended_at = null,
      grace_ends_at = null,
      cancelled_at = null,
      cancellation_effective_at = null,
      current_period_end = greatest(s.current_period_end, invoice_row.period_end)
  where s.id = invoice_row.subscription_id;

  insert into public.tenant_outbox_events (
    workspace_id, topic, payload, idempotency_key
  )
  values (
    invoice_row.workspace_id,
    'subscription.paid',
    jsonb_build_object(
      'workspaceId', invoice_row.workspace_id::text,
      'invoiceId', invoice_row.id::text,
      'invoiceNumber', invoice_row.number,
      'amountMinor', invoice_row.total_minor,
      'currency', invoice_row.currency,
      'periodEnd', invoice_row.period_end,
      'source', reported_source
    ),
    'subscription.paid:' || invoice_row.id::text
  )
  on conflict (workspace_id, idempotency_key) do nothing;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.initialize_workspace_entitlements(target_workspace_id uuid, target_plan_key text DEFAULT 'FREE'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  plan_version uuid;
  -- Prefixed so these cannot collide with the column names referenced in the
  -- `on conflict (...)` clauses below, which would otherwise be ambiguous.
  v_period_start timestamptz := date_trunc('month', now());
  v_period_end timestamptz := date_trunc('month', now()) + interval '1 month';
begin

  if public.app_current_actor() <> 'service' then
    if not exists (
      select 1 from public.workspaces w
      where w.id = target_workspace_id
        and w.created_by = public.app_current_user_id()
    ) or exists (
      select 1 from public.subscriptions s
      where s.workspace_id = target_workspace_id
    ) then
      raise exception 'Not authorized' using errcode = '42501';
    end if;
  end if;

  select pv.id into plan_version
  from public.plans p
  join public.plan_versions pv on pv.plan_id = p.id
  where p.key = target_plan_key
    and pv.lifecycle = 'PUBLISHED'
  order by pv.version desc
  limit 1;

  if plan_version is null then
    raise exception 'No published plan version for %', target_plan_key
      using errcode = 'P0009';
  end if;

  insert into public.subscriptions (
    workspace_id, plan_version_id, status, current_period_start, current_period_end
  )
  values (
    target_workspace_id, plan_version, 'ACTIVE', v_period_start, v_period_end
  )
  on conflict (workspace_id) do nothing;

  insert into public.usage_periods (workspace_id, period_start, period_end)
  values (target_workspace_id, v_period_start, v_period_end)
  on conflict (workspace_id, period_start) do nothing;

  -- Counters snapshot the limit at period open. A later plan change affects the
  -- next period, which is why the limit is copied rather than joined.
  insert into public.usage_counters (
    workspace_id, resource_key, period_start, period_end, hard_limit
  )
  select
    target_workspace_id,
    fd.key,
    v_period_start,
    v_period_end,
    case
      when pe.value is null or jsonb_typeof(pe.value) = 'null' then null
      when jsonb_typeof(pe.value) = 'number' then (pe.value)::bigint
      else null
    end
  from public.feature_definitions fd
  join public.plan_entitlements pe
    on pe.feature_key = fd.key
   and pe.plan_version_id = plan_version
  where fd.is_metered
  on conflict (workspace_id, resource_key, period_start) do nothing;

  insert into public.tenant_databases (workspace_id, storage_mode, provisioning_status)
  values (target_workspace_id, 'SHARED', 'READY')
  on conflict (workspace_id) do nothing;

  return target_workspace_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.refresh_workspace_limits(target_workspace_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  plan_version uuid;
  feature record;
  grant_value jsonb;
  plan_value jsonb;
  effective jsonb;
begin

  if public.app_current_actor() <> 'service'
     and not public.is_platform_admin()
     and not public.is_workspace_member(target_workspace_id, 'STAFF') then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  plan_version := public.active_plan_version_id(target_workspace_id);

  if plan_version is null then
    return;
  end if;

  for feature in
    select fd.key from public.feature_definitions fd where fd.is_metered
  loop
    select g.value into grant_value
    from public.entitlement_grants g
    where g.workspace_id = target_workspace_id
      and g.feature_key = feature.key
      and g.revoked_at is null
      and g.starts_at <= now()
      and (g.ends_at is null or g.ends_at > now())
    order by g.created_at desc
    limit 1;

    if found then
      effective := grant_value;
    else
      select pe.value into plan_value
      from public.plan_entitlements pe
      where pe.plan_version_id = plan_version
        and pe.feature_key = feature.key;

      if not found then
        continue;
      end if;

      effective := plan_value;
    end if;

    -- Counters hold a bigint (migration 0005), so byte-scale limits such
    -- as storage.bytes (50 GB on Premium) fit and propagate normally.
    if jsonb_typeof(effective) = 'number' then
      if (effective)::numeric > 9223372036854775807
         or (effective)::numeric < -9223372036854775808 then
        continue;
      end if;
    end if;

    update public.usage_counters c
    set hard_limit = public.limit_value_of(effective)
    where c.workspace_id = target_workspace_id
      and c.resource_key = feature.key
      and c.period_start <= now()
      and c.period_end > now();
  end loop;
end;
$function$
;

create or replace function public.conversion_integration_secret(target_store_id uuid)
returns table(pixel_id text, token_ciphertext text, test_event_code text)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  return query
  select i.pixel_id, i.token_ciphertext, i.test_event_code
  from public.store_conversion_integrations i
  where i.store_id = target_store_id
    and i.provider = 'META'
    and i.enabled;
end;
$function$;

create or replace function public.get_reporting_freshness()
returns table(name text, last_day date, last_run_at timestamp with time zone, note text)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  return query
  select c.name, c.last_day, c.last_run_at, c.note
  from public.report_checkpoints c
  order by c.name;
end;
$function$;

create or replace function public.count_lapsed_paid_subscriptions(p_grace interval default '1 day'::interval)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  lapsed integer;
begin
  if public.app_current_actor() <> 'service' then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select count(*)::integer into lapsed
  from public.subscriptions s
  where s.status in ('ACTIVE', 'TRIALING')
    and s.current_period_end < now() - p_grace
    and public.workspace_plan_is_paid(s.workspace_id);

  return lapsed;
end;
$function$;

create or replace function public.workspace_plan_is_paid(target_workspace_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  paid boolean;
begin
  if not public.is_platform_admin() then
    perform public.assert_usage_access(target_workspace_id);
  end if;

  select exists (
    select 1
    from public.subscriptions s
    join public.plan_prices pr
      on pr.plan_version_id = s.plan_version_id
     and pr.active
    where s.workspace_id = target_workspace_id
      and pr.amount_minor > 0
  ) into paid;

  return paid;
end;
$function$;
