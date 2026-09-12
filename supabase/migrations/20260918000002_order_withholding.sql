-- Over-limit orders are accepted, and withheld from the merchant.
--
-- `create_order` used to refuse at the monthly limit: `reserve_usage` raised
-- P0003, no order row was written, and the shopper was told the store could not
-- take orders. The merchant lost a sale they were never told about.
--
-- Now the sale goes through and the *details* are withheld until they upgrade.
-- The distinction that makes that work is between two questions:
--
--   "Does this order exist?"     -> yes, always, and it counts toward their total
--   "What is in this order?"     -> only below the limit
--
-- Enforcement is a row level security predicate rather than a filtered list in
-- the application. Any member can `select` from `orders` with their own session,
-- so a UI-only gate would be bypassable by querying PostgREST directly - and it
-- would be a gate rather than a boundary.

alter table public.orders
  add column order_sequence integer,
  add column period_start timestamptz;

comment on column public.orders.order_sequence is
  'This order''s ordinal within its usage period, stamped at creation. Null for orders created before withholding existed, which are never withheld.';
comment on column public.orders.period_start is
  'The usage period this order consumed. Only the current period can be withheld.';

-- The predicate reads one row by id on the hot paths below, and the sequence is
-- compared per workspace within a period.
create index orders_workspace_period_sequence_idx
  on public.orders (workspace_id, period_start, order_sequence);

-- ---------------------------------------------------------------------------
-- How many orders this workspace may see
-- ---------------------------------------------------------------------------

/**
 * The workspace's current `orders.monthly` allowance, or null for unlimited.
 *
 * **Fails open on purpose.** No subscription, no entitlement, an unrecognised
 * value - anything that cannot answer the question returns null, which reads as
 * unlimited and withholds nothing. This is a commercial gate, and a config
 * mistake must never hide a merchant's own data from them.
 *
 * There is deliberately no `assert_usage_access` here: this is called once per
 * policy evaluation, and the policies that call it have already established
 * membership.
 */
create or replace function public.merchant_order_limit(
  target_workspace_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  plan_version uuid;
  granted boolean;
  value jsonb;
begin
  select s.plan_version_id into plan_version
  from public.subscriptions s
  where s.workspace_id = target_workspace_id;

  if plan_version is null then
    return null;
  end if;

  select true, pe.value
  into granted, value
  from public.plan_entitlements pe
  where pe.plan_version_id = plan_version
    and pe.feature_key = 'orders.monthly';

  if not coalesce(granted, false) or value is null then
    -- Not granted, or granted as null - which is how this schema spells
    -- unlimited. Both mean "no ceiling".
    return null;
  end if;

  if jsonb_typeof(value) <> 'number' then
    return null;
  end if;

  return (value)::integer;
exception
  when others then
    return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- The predicate every policy uses
-- ---------------------------------------------------------------------------

/**
 * Is this order's detail withheld from the workspace's members?
 *
 * Three ways to be visible, and the first two are what keep this from being a
 * data-hostage feature:
 *
 *   1. No sequence - created before withholding existed. Grandfathering is by
 *      construction rather than by a backfill that guesses at history.
 *   2. An earlier period. Downgrading must never take away last month's records.
 *   3. At or below the current limit - compared **now**, not when the order was
 *      placed, which is what makes an upgrade reveal orders immediately.
 */
create or replace function public.is_order_withheld(target_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  order_row public.orders;
  limit_value integer;
begin
  select * into order_row from public.orders o where o.id = target_order_id;

  if order_row.id is null then
    return false;
  end if;

  perform public.assert_usage_access(order_row.workspace_id);

  if order_row.order_sequence is null or order_row.period_start is null then
    return false;
  end if;

  -- Periods are calendar months: `initialize_workspace_entitlements` and
  -- `ensure_usage_period` both open them with `date_trunc('month', now())`.
  -- That is what lets this compare without a lookup, and it is the one thing
  -- that must change here if billing periods are ever decoupled from the
  -- calendar month.
  if order_row.period_start < date_trunc('month', now()) then
    return false;
  end if;

  limit_value := public.merchant_order_limit(order_row.workspace_id);

  if limit_value is null then
    return false;
  end if;

  return order_row.order_sequence > limit_value;
end;
$$;

-- ---------------------------------------------------------------------------
-- The policies
-- ---------------------------------------------------------------------------
-- Every child table goes through the same predicate, so an order that is
-- withheld cannot be reassembled from its line items.

drop policy if exists "orders_select_member" on public.orders;
create policy "orders_select_member"
  on public.orders for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and not public.is_order_withheld(id)
  );

drop policy if exists "order_items_select_member" on public.order_items;
create policy "order_items_select_member"
  on public.order_items for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and not public.is_order_withheld(order_id)
  );

drop policy if exists "order_status_history_select_member" on public.order_status_history;
create policy "order_status_history_select_member"
  on public.order_status_history for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and not public.is_order_withheld(order_id)
  );

drop policy if exists "payment_attempts_select_member" on public.payment_attempts;
create policy "payment_attempts_select_member"
  on public.payment_attempts for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and not public.is_order_withheld(order_id)
  );

drop policy if exists "order_refunds_select_member" on public.order_refunds;
create policy "order_refunds_select_member"
  on public.order_refunds for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    and not public.is_order_withheld(order_id)
  );

-- ---------------------------------------------------------------------------
-- reserve_usage learns to allow overage
-- ---------------------------------------------------------------------------
-- The old signature is dropped rather than replaced: a different parameter list
-- makes `create or replace` create an *overload*, so both versions exist and
-- every 4-argument call fails with an ambiguity error that never mentions the
-- function. Dropping takes the grants with it, hence re-issuing them below.

drop function if exists public.reserve_usage(uuid, text, integer, text);

create or replace function public.reserve_usage(
  target_workspace_id uuid,
  target_resource_key text,
  amount integer,
  idempotency_key text,
  p_allow_overage boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  counter public.usage_counters;
  existing_id uuid;
  reservation_id uuid;
begin
  perform public.assert_usage_access(target_workspace_id);

  if amount is null or amount <= 0 then
    raise exception 'Reservation amount must be positive' using errcode = '22023';
  end if;

  if idempotency_key is null or length(trim(idempotency_key)) = 0 then
    raise exception 'An idempotency key is required' using errcode = '22023';
  end if;

  -- Serialise concurrent calls carrying the same key before the read below.
  perform pg_advisory_xact_lock(
    hashtext(target_workspace_id::text || ':' || idempotency_key)
  );

  select r.id into existing_id
  from public.usage_reservations r
  where r.workspace_id = target_workspace_id
    and r.idempotency_key = reserve_usage.idempotency_key;

  if existing_id is not null then
    return existing_id;
  end if;

  -- Self-heal a lapsed period so a missing rollover job cannot block the
  -- workspace. Returns immediately when the period is already open.
  perform public.ensure_usage_period(target_workspace_id);

  select c.* into counter
  from public.usage_counters c
  where c.workspace_id = target_workspace_id
    and c.resource_key = target_resource_key
    and c.period_start <= now()
    and c.period_end > now()
  for update;

  -- Still possible when the resource is not metered on this plan, which is a
  -- different problem from a lapsed period.
  if counter.id is null then
    raise exception 'No usage counter for %', target_resource_key
      using errcode = 'P0004';
  end if;

  -- Blocks by default, and that default is what every other metered resource
  -- relies on: a second store, a fourth teammate or a larger upload has no
  -- meaning past the limit, so refusing is the only sensible answer.
  --
  -- `p_allow_overage` exists for exactly one caller. An order past the monthly
  -- limit is still a sale, and turning a shopper away is a worse outcome than
  -- showing the merchant a locked row - so `create_order` records the slot anyway
  -- and withholds the order from them instead.
  if not coalesce(p_allow_overage, false)
     and counter.hard_limit is not null
     and counter.used + counter.reserved + amount > counter.hard_limit then
    raise exception 'Usage limit reached for %', target_resource_key
      using errcode = 'P0003';
  end if;

  update public.usage_counters
  set reserved = reserved + amount
  where id = counter.id;

  insert into public.usage_reservations (
    workspace_id, counter_id, resource_key, idempotency_key, amount, state
  )
  values (
    target_workspace_id, counter.id, target_resource_key, idempotency_key, amount, 'RESERVED'
  )
  returning id into reservation_id;

  return reservation_id;
end;
$$;


revoke execute on function public.reserve_usage(uuid, text, integer, text, boolean)
  from public, anon;
grant execute on function public.reserve_usage(uuid, text, integer, text, boolean)
  to authenticated, service_role;

revoke execute on function public.merchant_order_limit(uuid) from public, anon;
grant execute on function public.merchant_order_limit(uuid) to authenticated, service_role;

revoke execute on function public.is_order_withheld(uuid) from public, anon;
grant execute on function public.is_order_withheld(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- create_order takes the order anyway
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
$$;


-- ---------------------------------------------------------------------------
-- The summary stops counting money it will not show
-- ---------------------------------------------------------------------------
-- Dropped rather than replaced: the return type gains a column, and
-- `create or replace` refuses that (42P13). The grants go with it, hence
-- re-issuing them below.

drop function if exists public.workspace_commerce_summary(uuid);

create or replace function public.workspace_commerce_summary(
  target_workspace_id uuid
)
returns table (
  orders_total integer,
  orders_awaiting_payment integer,
  orders_paid integer,
  -- Orders past the plan's monthly limit. Counted, never described: the merchant
  -- is told there is something to upgrade for and nothing about what it is.
  orders_withheld integer,
  customers_total integer,
  -- Revenue keyed by currency. A workspace may hold stores in more than one
  -- currency, and adding those together would produce a number that means
  -- nothing, so they are reported separately.
  revenue_by_currency jsonb
)
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  perform public.assert_usage_access(target_workspace_id);

  return query
  select
    (
      select count(*)::integer
      from public.orders o
      where o.workspace_id = target_workspace_id
    ),
    (
      select count(*)::integer
      from public.orders o
      where o.workspace_id = target_workspace_id
        and o.status = 'PENDING_PAYMENT'
        and not public.is_order_withheld(o.id)
    ),
    -- Paid is `paid_at is not null` rather than a list of statuses: an order
    -- that has moved on to PROCESSING, COMPLETED or REFUNDED was still paid,
    -- and a status list would have to be kept in step with the enum forever.
    (
      select count(*)::integer
      from public.orders o
      where o.workspace_id = target_workspace_id
        and o.paid_at is not null
        and not public.is_order_withheld(o.id)
    ),
    (
      select count(*)::integer
      from public.orders o
      where o.workspace_id = target_workspace_id
        and public.is_order_withheld(o.id)
    ),
    (
      select count(*)::integer
      from public.customers c
      where c.workspace_id = target_workspace_id
    ),
    coalesce(
      (
        select jsonb_object_agg(paid.currency, paid.total)
        from (
          select o.currency, sum(o.total_minor)::bigint as total
          from public.orders o
          where o.workspace_id = target_workspace_id
            and o.paid_at is not null
            and not public.is_order_withheld(o.id)
          group by o.currency
        ) paid
      ),
      '{}'::jsonb
    );
end;
$$;

revoke execute on function public.workspace_commerce_summary(uuid) from public, anon;
grant execute on function public.workspace_commerce_summary(uuid)
  to authenticated, service_role;
