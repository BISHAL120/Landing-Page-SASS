-- Order operations pack for Bikry (BD-only, BDT):
--   * call-confirm workflow + call attempt log
--   * duplicate-order warning configuration
--   * store-level blocked phone list (enforced at checkout)
--   * low-stock alerts (per-product threshold, in-app only)
--
-- Customer phone history and own-store risk scoring are read-only aggregates
-- over the existing orders/incomplete_orders tables, so they need no new
-- tables beyond the ones below.

-- ---------------------------------------------------------------------------
-- 1. Enums and order confirmation columns
-- ---------------------------------------------------------------------------

create type public.order_confirmation_state as enum (
  'PENDING_CALL',
  'CONFIRMED',
  'UNREACHABLE',
  'CANCELLED_BY_CUSTOMER'
);

create type public.low_stock_alert_status as enum ('ACTIVE', 'RESOLVED');

alter table public.orders
  add column confirmation_state public.order_confirmation_state
    not null default 'PENDING_CALL',
  add column confirmation_note text,
  add column confirmation_updated_at timestamp with time zone,
  add column confirmation_updated_by uuid
    references public.profiles(id) on delete set null;

alter table public.orders
  add constraint orders_confirmation_note_length
  check (confirmation_note is null or char_length(confirmation_note) <= 2000);

create index orders_workspace_confirmation_idx
  on public.orders (workspace_id, confirmation_state, created_at desc);

-- Duplicate-order warning window, configured per store. Minutes.
alter table public.store_settings
  add column duplicate_window_minutes integer not null default 60;

alter table public.store_settings
  add constraint store_settings_duplicate_window_range
  check (duplicate_window_minutes between 1 and 44640);

-- ---------------------------------------------------------------------------
-- 2. Call attempt log
-- ---------------------------------------------------------------------------

create table public.order_call_attempts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  caller_id uuid references public.profiles(id) on delete set null,
  caller_label text not null default '',
  note text not null default '',
  created_at timestamp with time zone not null default now(),
  constraint order_call_attempts_note_length
    check (char_length(note) <= 2000)
);

create index order_call_attempts_order_idx
  on public.order_call_attempts (order_id, created_at desc);
create index order_call_attempts_workspace_idx
  on public.order_call_attempts (workspace_id);

-- ---------------------------------------------------------------------------
-- 3. Blocked phone list per store
-- ---------------------------------------------------------------------------

create table public.store_blocked_phones (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  phone text not null,
  reason text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamp with time zone not null default now(),
  constraint store_blocked_phones_phone_format
    check (phone ~ '^\+8801[3-9][0-9]{8}$'),
  constraint store_blocked_phones_reason_length
    check (reason is null or char_length(reason) <= 200),
  constraint store_blocked_phones_store_phone_unique unique (store_id, phone)
);

create index store_blocked_phones_workspace_idx
  on public.store_blocked_phones (workspace_id);

-- ---------------------------------------------------------------------------
-- 4. Low-stock alerts (in-app only)
-- ---------------------------------------------------------------------------

create table public.low_stock_alerts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  status public.low_stock_alert_status not null default 'ACTIVE',
  stock_quantity integer not null check (stock_quantity >= 0),
  threshold integer not null check (threshold >= 0),
  triggered_at timestamp with time zone not null default now(),
  last_triggered_at timestamp with time zone not null default now(),
  resolved_at timestamp with time zone,
  updated_at timestamp with time zone not null default now(),
  constraint low_stock_alerts_product_unique unique (product_id)
);

create index low_stock_alerts_workspace_status_idx
  on public.low_stock_alerts (workspace_id, status, last_triggered_at desc);

-- ---------------------------------------------------------------------------
-- 5. Scope guards for child rows
-- ---------------------------------------------------------------------------

create or replace function public.enforce_order_scoped_child()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if not exists (
    select 1
    from public.orders o
    where o.id = new.order_id
      and o.workspace_id = new.workspace_id
      and o.store_id = new.store_id
  ) then
    raise exception 'Order does not belong to this workspace store'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

drop trigger if exists order_call_attempts_validate_order on public.order_call_attempts;
create trigger order_call_attempts_validate_order
  before insert or update on public.order_call_attempts
  for each row execute function public.enforce_order_scoped_child();

drop trigger if exists store_blocked_phones_validate_store on public.store_blocked_phones;
create trigger store_blocked_phones_validate_store
  before insert or update on public.store_blocked_phones
  for each row execute function public.enforce_store_scoped_child();

create or replace function public.enforce_product_scoped_child()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if not exists (
    select 1
    from public.products p
    where p.id = new.product_id
      and p.workspace_id = new.workspace_id
      and p.store_id = new.store_id
  ) then
    raise exception 'Product does not belong to this workspace store'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

drop trigger if exists low_stock_alerts_validate_product on public.low_stock_alerts;
create trigger low_stock_alerts_validate_product
  before insert or update on public.low_stock_alerts
  for each row execute function public.enforce_product_scoped_child();

-- ---------------------------------------------------------------------------
-- 6. Row level security
-- ---------------------------------------------------------------------------

alter table public.order_call_attempts enable row level security;

create policy "order_call_attempts_select_member" on public.order_call_attempts
  for select using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id)
  );

create policy "order_call_attempts_insert_admin" on public.order_call_attempts
  for insert with check (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  );

create policy "order_call_attempts_service_all" on public.order_call_attempts
  for all using (public.app_current_actor() = 'service')
  with check (public.app_current_actor() = 'service');

alter table public.store_blocked_phones enable row level security;

create policy "store_blocked_phones_select_member" on public.store_blocked_phones
  for select using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id)
  );

create policy "store_blocked_phones_insert_admin" on public.store_blocked_phones
  for insert with check (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  );

create policy "store_blocked_phones_update_admin" on public.store_blocked_phones
  for update using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  ) with check (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  );

create policy "store_blocked_phones_delete_admin" on public.store_blocked_phones
  for delete using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  );

create policy "store_blocked_phones_service_all" on public.store_blocked_phones
  for all using (public.app_current_actor() = 'service')
  with check (public.app_current_actor() = 'service');

alter table public.low_stock_alerts enable row level security;

create policy "low_stock_alerts_select_member" on public.low_stock_alerts
  for select using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id)
  );

create policy "low_stock_alerts_service_all" on public.low_stock_alerts
  for all using (public.app_current_actor() = 'service')
  with check (public.app_current_actor() = 'service');

-- ---------------------------------------------------------------------------
-- 7. Confirmation transition guard and workflow functions
-- ---------------------------------------------------------------------------

create or replace function public.is_valid_confirmation_transition(
  from_state public.order_confirmation_state,
  to_state public.order_confirmation_state
)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select case
    when from_state is null or to_state is null then false
    when from_state = to_state then false
    when from_state = 'PENDING_CALL'
      then to_state in ('CONFIRMED', 'UNREACHABLE', 'CANCELLED_BY_CUSTOMER')
    when from_state = 'UNREACHABLE'
      then to_state in ('PENDING_CALL', 'CONFIRMED', 'CANCELLED_BY_CUSTOMER')
    when from_state = 'CONFIRMED'
      then to_state = 'CANCELLED_BY_CUSTOMER'
    else false
  end;
$function$;

create or replace function public.guard_order_confirmation_transition()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.confirmation_state is distinct from old.confirmation_state
     and not public.is_valid_confirmation_transition(
       old.confirmation_state, new.confirmation_state
     ) then
    raise exception 'Invalid order confirmation transition from % to %',
      old.confirmation_state, new.confirmation_state
      using errcode = 'P0019';
  end if;

  return new;
end;
$function$;

drop trigger if exists orders_confirmation_transition_guard on public.orders;
create trigger orders_confirmation_transition_guard
  before update of confirmation_state on public.orders
  for each row execute function public.guard_order_confirmation_transition();

-- ---------------------------------------------------------------------------
-- 8. Low-stock evaluation and triggers
-- ---------------------------------------------------------------------------

create or replace function public.product_effective_stock(target_product_id uuid)
returns integer
language sql
stable
set search_path = ''
as $function$
  select case
    when exists (
      select 1
      from public.product_variants v
      where v.product_id = p.id and v.is_active
    ) then coalesce((
      select sum(v.stock_quantity)::integer
      from public.product_variants v
      where v.product_id = p.id and v.is_active
    ), 0)
    else p.stock_quantity
  end
  from public.products p
  where p.id = target_product_id;
$function$;

create or replace function public.evaluate_low_stock_alert(target_product_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  product_row public.products;
  effective integer;
  is_low boolean;
begin
  select * into product_row from public.products p where p.id = target_product_id;

  if product_row.id is null then
    return;
  end if;

  effective := greatest(
    coalesce(public.product_effective_stock(product_row.id), 0),
    0
  );

  is_low := product_row.track_inventory
    and product_row.low_stock_threshold is not null
    and product_row.availability <> 'ARCHIVED'
    and effective <= product_row.low_stock_threshold;

  if is_low then
    insert into public.low_stock_alerts (
      workspace_id, store_id, product_id, status, stock_quantity, threshold,
      triggered_at, last_triggered_at, resolved_at, updated_at
    )
    values (
      product_row.workspace_id, product_row.store_id, product_row.id, 'ACTIVE',
      effective, product_row.low_stock_threshold,
      now(), now(), null, now()
    )
    on conflict (product_id) do update set
      workspace_id = excluded.workspace_id,
      store_id = excluded.store_id,
      status = 'ACTIVE',
      stock_quantity = excluded.stock_quantity,
      threshold = excluded.threshold,
      last_triggered_at = now(),
      resolved_at = null,
      updated_at = now();
  else
    update public.low_stock_alerts
    set status = 'RESOLVED',
        stock_quantity = effective,
        threshold = coalesce(product_row.low_stock_threshold, threshold),
        resolved_at = coalesce(resolved_at, now()),
        updated_at = now()
    where product_id = product_row.id
      and status = 'ACTIVE';
  end if;
end;
$function$;

create or replace function public.evaluate_low_stock_alerts_for_order(target_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  product_id uuid;
begin
  for product_id in
    select distinct oi.product_id
    from public.order_items oi
    where oi.order_id = target_order_id
      and oi.product_id is not null
  loop
    perform public.evaluate_low_stock_alert(product_id);
  end loop;
end;
$function$;

create or replace function public.products_low_stock_alert_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform public.evaluate_low_stock_alert(new.id);
  return new;
end;
$function$;

drop trigger if exists products_low_stock_alert_insert on public.products;
create trigger products_low_stock_alert_insert
  after insert on public.products
  for each row execute function public.products_low_stock_alert_trigger();

drop trigger if exists products_low_stock_alert_update on public.products;
create trigger products_low_stock_alert_update
  after update of stock_quantity, low_stock_threshold, track_inventory, availability
  on public.products
  for each row execute function public.products_low_stock_alert_trigger();

create or replace function public.product_variants_low_stock_alert_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    perform public.evaluate_low_stock_alert(old.product_id);
    return old;
  end if;

  perform public.evaluate_low_stock_alert(new.product_id);

  if tg_op = 'UPDATE' and old.product_id is distinct from new.product_id then
    perform public.evaluate_low_stock_alert(old.product_id);
  end if;

  return new;
end;
$function$;

drop trigger if exists product_variants_low_stock_alert_insert on public.product_variants;
create trigger product_variants_low_stock_alert_insert
  after insert on public.product_variants
  for each row execute function public.product_variants_low_stock_alert_trigger();

drop trigger if exists product_variants_low_stock_alert_update on public.product_variants;
create trigger product_variants_low_stock_alert_update
  after update of stock_quantity, is_active, product_id on public.product_variants
  for each row execute function public.product_variants_low_stock_alert_trigger();

drop trigger if exists product_variants_low_stock_alert_delete on public.product_variants;
create trigger product_variants_low_stock_alert_delete
  after delete on public.product_variants
  for each row execute function public.product_variants_low_stock_alert_trigger();

-- Backfill alerts for products that are already at or below threshold.
select public.evaluate_low_stock_alert(id) from public.products;

-- ---------------------------------------------------------------------------
-- 9. Confirmation state and call attempt functions
-- ---------------------------------------------------------------------------

create or replace function public.set_order_confirmation_state(
  target_order_id uuid,
  p_next_state public.order_confirmation_state,
  p_note text default null
)
returns public.orders
language plpgsql
security definer
set search_path = ''
as $function$
declare
  caller_id uuid := public.app_current_user_id();
  order_row public.orders;
begin
  if caller_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into order_row
  from public.orders o
  where o.id = target_order_id
  for update;

  if order_row.id is null then
    raise exception 'Unknown order' using errcode = 'P0016';
  end if;

  if not public.is_workspace_member(order_row.workspace_id, 'ADMIN') then
    raise exception 'Not authorized to update this order'
      using errcode = '42501';
  end if;

  if p_next_state is null then
    raise exception 'A confirmation state is required'
      using errcode = '22023';
  end if;

  if p_note is not null and char_length(p_note) > 2000 then
    raise exception 'That note is too long' using errcode = '22023';
  end if;

  if not public.is_valid_confirmation_transition(
    order_row.confirmation_state, p_next_state
  ) then
    raise exception 'Cannot move confirmation state from % to %',
      order_row.confirmation_state, p_next_state
      using errcode = 'P0019';
  end if;

  update public.orders
  set confirmation_state = p_next_state,
      confirmation_note = nullif(btrim(coalesce(p_note, '')), ''),
      confirmation_updated_at = now(),
      confirmation_updated_by = caller_id
  where id = order_row.id
  returning * into order_row;

  perform public.evaluate_low_stock_alerts_for_order(order_row.id);

  return order_row;
end;
$function$;

create or replace function public.log_order_call_attempt(
  target_order_id uuid,
  p_note text,
  p_next_state public.order_confirmation_state default null
)
returns public.order_call_attempts
language plpgsql
security definer
set search_path = ''
as $function$
declare
  caller_id uuid := public.app_current_user_id();
  order_row public.orders;
  attempt_row public.order_call_attempts;
  caller_label text;
  clean_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if caller_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into order_row
  from public.orders o
  where o.id = target_order_id
  for update;

  if order_row.id is null then
    raise exception 'Unknown order' using errcode = 'P0016';
  end if;

  if not public.is_workspace_member(order_row.workspace_id, 'ADMIN') then
    raise exception 'Not authorized to update this order'
      using errcode = '42501';
  end if;

  if p_note is not null and char_length(p_note) > 2000 then
    raise exception 'That note is too long' using errcode = '22023';
  end if;

  select coalesce(nullif(btrim(p.full_name), ''), p.email, 'Unknown')
  into caller_label
  from public.profiles p
  where p.id = caller_id;

  caller_label := coalesce(caller_label, 'Unknown');

  if p_next_state is not null then
    if not public.is_valid_confirmation_transition(
      order_row.confirmation_state, p_next_state
    ) then
      raise exception 'Cannot move confirmation state from % to %',
        order_row.confirmation_state, p_next_state
        using errcode = 'P0019';
    end if;

    update public.orders
    set confirmation_state = p_next_state,
        confirmation_note = clean_note,
        confirmation_updated_at = now(),
        confirmation_updated_by = caller_id
    where id = order_row.id
    returning * into order_row;
  end if;

  insert into public.order_call_attempts (
    workspace_id, store_id, order_id, caller_id, caller_label, note
  )
  values (
    order_row.workspace_id, order_row.store_id, order_row.id,
    caller_id, caller_label, coalesce(clean_note, '')
  )
  returning * into attempt_row;

  perform public.evaluate_low_stock_alerts_for_order(order_row.id);

  return attempt_row;
end;
$function$;

create or replace function public.bulk_confirm_orders(
  target_workspace_id uuid,
  p_order_ids uuid[],
  p_note text default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  caller_id uuid := public.app_current_user_id();
  affected integer := 0;
  clean_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if caller_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized to update orders in this workspace'
      using errcode = '42501';
  end if;

  if p_note is not null and char_length(p_note) > 2000 then
    raise exception 'That note is too long' using errcode = '22023';
  end if;

  if p_order_ids is null or array_length(p_order_ids, 1) is null then
    return 0;
  end if;

  update public.orders
  set confirmation_state = 'CONFIRMED',
      confirmation_note = coalesce(clean_note, confirmation_note),
      confirmation_updated_at = now(),
      confirmation_updated_by = caller_id
  where workspace_id = target_workspace_id
    and id = any(p_order_ids)
    and confirmation_state in ('PENDING_CALL', 'UNREACHABLE');

  get diagnostics affected = row_count;
  return affected;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 10. create_order: block list enforcement + low-stock evaluation
-- ---------------------------------------------------------------------------
-- Replaces the 6-argument signature from 0030 with the same body plus:
--   * normalized phone rejected with P0037 when the store has blocked it
--   * low-stock alerts re-evaluated for the ordered product

CREATE OR REPLACE FUNCTION public.create_order(target_store_id uuid, order_quantity integer, customer_data jsonb, target_variant_id uuid DEFAULT NULL::uuid, idempotency_key text DEFAULT NULL::text, coupon_code text DEFAULT NULL::text)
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
  coupon public.store_coupons;
  applied_coupon_id uuid;
  applied_coupon_code text;
  normalized_phone text;
  subtotal_amount integer;
  discount_amount integer := 0;
  redemption_count integer;
  phone_redemption_count integer;
  normalized_coupon text;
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

  normalized_phone := public.normalize_bd_phone(shopper_phone);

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

  -- Block list is enforced server-side at the store boundary before any usage
  -- slot is held. The list is per store and workspace, so a block at one store
  -- never leaks to another store or another tenant.
  if normalized_phone is not null
     and exists (
       select 1
       from public.store_blocked_phones b
       where b.store_id = store.id
         and b.workspace_id = store.workspace_id
         and b.phone = normalized_phone
     ) then
    raise exception 'This phone number cannot place orders at this store'
      using errcode = 'P0037';
  end if;

  subtotal_amount := unit_price * order_quantity;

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
    -- -------------------------------------------------------------------
    -- Coupon validation and discount, inside the reservation's try block so
    -- any refusal releases the held slot.
    -- -------------------------------------------------------------------
    if coupon_code is not null and length(btrim(coupon_code)) > 0 then
      normalized_coupon := upper(btrim(coupon_code));

      -- Locked so two checkouts cannot both read the same redemption count and
      -- both pass a maximum. The second waits here until the first commits.
      select * into coupon
      from public.store_coupons c
      where c.store_id = store.id
        and c.code = normalized_coupon
      for update;

      if coupon.id is null then
        raise exception 'That coupon code is not valid' using errcode = 'P0030';
      end if;

      if not coupon.is_active then
        raise exception 'That coupon is no longer active' using errcode = 'P0031';
      end if;

      if coupon.expires_at is not null and coupon.expires_at <= now() then
        raise exception 'That coupon has expired' using errcode = 'P0032';
      end if;

      if subtotal_amount < coupon.min_order_minor then
        raise exception 'The order total is below this coupon''s minimum'
          using errcode = 'P0033';
      end if;

      if coupon.max_redemptions is not null then
        select count(*) into redemption_count
        from public.coupon_redemptions r
        where r.coupon_id = coupon.id;

        if redemption_count >= coupon.max_redemptions then
          raise exception 'That coupon has reached its usage limit'
            using errcode = 'P0034';
        end if;
      end if;

      if shopper_phone is null then
        raise exception 'Enter your phone number to use this coupon'
          using errcode = 'P0036';
      end if;

      normalized_phone := public.normalize_bd_phone(shopper_phone);

      if normalized_phone is null then
        raise exception 'A valid Bangladeshi mobile number is required to use this coupon'
          using errcode = 'P0036';
      end if;

      select count(*) into phone_redemption_count
      from public.coupon_redemptions r
      where r.coupon_id = coupon.id
        and r.customer_phone = normalized_phone;

      if phone_redemption_count >= coupon.per_phone_limit then
        raise exception 'This coupon has already been used with this phone number'
          using errcode = 'P0035';
      end if;

      if coupon.discount_type = 'PERCENT' then
        discount_amount := floor(
          (subtotal_amount::numeric * coupon.percent_off) / 100
        )::integer;

        if coupon.max_discount_minor is not null then
          discount_amount := least(discount_amount, coupon.max_discount_minor);
        end if;
      else
        -- A fixed coupon can discount an order to zero but never below it.
        discount_amount := least(coupon.amount_off_minor, subtotal_amount);
      end if;

      discount_amount := greatest(least(discount_amount, subtotal_amount), 0);
      applied_coupon_id := coupon.id;
      applied_coupon_code := coupon.code;
    end if;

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
      order_sequence, period_start,
      coupon_id, coupon_code, discount_minor
    )
    values (
      store.workspace_id, store.id, customer_id, 'PENDING_PAYMENT', product.currency,
      subtotal_amount, subtotal_amount - discount_amount,
      shopper_email, shopper_name, shopper_phone, shopper_notes,
      case when jsonb_typeof(customer_data -> 'consent') = 'object'
           then customer_data -> 'consent'
           else '{}'::jsonb
      end,
      reservation_id, create_order.idempotency_key,
      order_sequence, period_start,
      applied_coupon_id, applied_coupon_code, discount_amount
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

    -- Stock changes can cross the low-stock threshold; an order is also an
    -- eval point so the in-app alert list stays current after checkout.
    perform public.evaluate_low_stock_alert(product.id);

    insert into public.order_status_history (
      workspace_id, order_id, from_status, to_status, reason
    )
    values (
      store.workspace_id, created.id, null, 'PENDING_PAYMENT',
      'Order created at checkout'
    );

    if applied_coupon_id is not null then
      insert into public.coupon_redemptions (
        workspace_id, store_id, coupon_id, order_id, customer_phone, discount_minor
      )
      values (
        store.workspace_id, store.id, applied_coupon_id, created.id,
        normalized_phone, discount_amount
      );
    end if;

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
$function$;

-- ---------------------------------------------------------------------------
-- 11. Section catalogue parity for the flash-sale countdown
-- ---------------------------------------------------------------------------
-- 0030 added the flash-sale/countdown@1 section definition but did not seed
-- it into the catalogue tables. A fresh database built from migrations must
-- match the compiled registry, otherwise the marketplace install gate has no
-- variant row for the section.

insert into public.marketplace_items (
  slug, name, description, category, tags, lifecycle, sort_order
)
values (
  'flash-sale-countdown',
  'Flash sale — countdown',
  'A limited-time offer with a live countdown and a button to the order form.',
  'CTA',
  array['offer', 'countdown', 'flash-sale', 'sale', 'urgent'],
  'PUBLISHED',
  110
)
on conflict (slug) do nothing;

insert into public.marketplace_variants (
  item_id, component, variant, version, lifecycle
)
select i.id, 'flash-sale', 'countdown', 1, 'PUBLISHED'
from public.marketplace_items i
where i.slug = 'flash-sale-countdown'
on conflict (component, variant, version) do nothing;

insert into public.marketplace_prices (
  variant_id, entitlement_type, currency, amount_minor, active, active_from, active_to
)
select v.id, 'FREE', 'BDT', 0, true, now(), null
from public.marketplace_variants v
where v.component = 'flash-sale'
  and v.variant = 'countdown'
  and v.version = 1
  and not exists (
    select 1
    from public.marketplace_prices p
    where p.variant_id = v.id
      and p.active
  );
