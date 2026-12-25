-- Offers: per-store coupons, WhatsApp contact setting, incomplete-order
-- capture, and the flash-sale section's supporting event type.
--
-- Money is always BDT minor units. Coupon expiry is stored as an absolute
-- timestamptz; the dashboard converts the merchant's Asia/Dhaka input, and the
-- redemption path compares against now() in the database so a client clock can
-- never keep an expired coupon alive.

create type public.coupon_discount_type as enum ('PERCENT', 'FIXED');
create type public.incomplete_order_status as enum ('NEW', 'RECOVERED');

-- ---------------------------------------------------------------------------
-- 1. Store settings: WhatsApp number
-- ---------------------------------------------------------------------------
-- Nullable: a store without a WhatsApp number simply does not show the buttons.
-- Stored in E.164 form (+8801XXXXXXXXX) so wa.me links need no re-parsing.

alter table public.store_settings
  add column whatsapp_number text;

alter table public.store_settings
  add constraint store_settings_whatsapp_number_format
  check (whatsapp_number is null or whatsapp_number ~ '^\+8801[3-9][0-9]{8}$');

-- ---------------------------------------------------------------------------
-- 2. Coupons
-- ---------------------------------------------------------------------------

create table public.store_coupons (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  code text not null,
  discount_type public.coupon_discount_type not null,
  percent_off integer,
  amount_off_minor integer,
  min_order_minor integer not null default 0,
  max_discount_minor integer,
  max_redemptions integer,
  per_phone_limit integer not null default 1,
  expires_at timestamp with time zone,
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint store_coupons_code_format
    check (code = upper(btrim(code)) and code ~ '^[A-Z0-9_-]{3,32}$'),
  constraint store_coupons_store_code_unique unique (store_id, code),
  constraint store_coupons_discount_values check (
    (discount_type = 'PERCENT' and percent_off between 1 and 100 and amount_off_minor is null)
    or
    (discount_type = 'FIXED' and amount_off_minor > 0 and percent_off is null)
  ),
  constraint store_coupons_min_order_nonnegative check (min_order_minor >= 0),
  constraint store_coupons_cap_positive check (max_discount_minor is null or max_discount_minor > 0),
  constraint store_coupons_max_redemptions_positive check (max_redemptions is null or max_redemptions > 0),
  constraint store_coupons_per_phone_limit_positive check (per_phone_limit >= 1)
);

create index store_coupons_workspace_idx on public.store_coupons (workspace_id);
create index store_coupons_store_active_idx on public.store_coupons (store_id, is_active);

-- One row per order that redeemed a coupon. The unique (coupon_id, order_id)
-- constraint is the idempotency backstop: create_order returns an existing
-- order before reaching the insert, so a replay can never record two
-- redemptions, and the database refuses it even if that check were bypassed.
create table public.coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  coupon_id uuid not null references public.store_coupons(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  customer_phone text not null,
  discount_minor integer not null check (discount_minor >= 0),
  created_at timestamp with time zone not null default now(),
  constraint coupon_redemptions_coupon_order_unique unique (coupon_id, order_id),
  constraint coupon_redemptions_phone_format
    check (customer_phone ~ '^\+8801[3-9][0-9]{8}$')
);

create index coupon_redemptions_coupon_phone_idx
  on public.coupon_redemptions (coupon_id, customer_phone);
create index coupon_redemptions_workspace_idx
  on public.coupon_redemptions (workspace_id);

alter table public.orders
  add column coupon_id uuid references public.store_coupons(id) on delete set null,
  add column coupon_code text,
  add column discount_minor integer not null default 0;

alter table public.orders
  add constraint orders_discount_nonnegative check (discount_minor >= 0);

-- ---------------------------------------------------------------------------
-- 3. Incomplete orders
-- ---------------------------------------------------------------------------
-- Captured from the checkout form once a shopper has typed a valid name and
-- BD phone, before payment. Deliberately no email, payment provider reference,
-- attempt or order fields: the merchant only needs a way to call or WhatsApp
-- the shopper back.

create table public.incomplete_orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  phone text not null,
  product_id uuid references public.products(id) on delete set null,
  variant_id uuid references public.product_variants(id) on delete set null,
  quantity integer not null default 1,
  status public.incomplete_order_status not null default 'NEW',
  -- Asia/Dhaka calendar day the capture belongs to. Computed by the insert, so
  -- one shopper is one row per store per day regardless of how many times the
  -- debounced form fires.
  captured_day date not null default ((now() at time zone 'Asia/Dhaka')::date),
  recovered_order_id uuid references public.orders(id) on delete set null,
  recovered_at timestamp with time zone,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint incomplete_orders_name_length
    check (char_length(btrim(name)) between 1 and 200),
  constraint incomplete_orders_phone_format
    check (phone ~ '^\+8801[3-9][0-9]{8}$'),
  constraint incomplete_orders_quantity_range check (quantity between 1 and 10),
  constraint incomplete_orders_store_phone_day_unique
    unique (store_id, phone, captured_day)
);

create index incomplete_orders_workspace_status_idx
  on public.incomplete_orders (workspace_id, status, created_at desc);

-- ---------------------------------------------------------------------------
-- 4. Child rows must belong to their workspace's store
-- ---------------------------------------------------------------------------
-- RLS checks workspace membership, not that the named store is in that same
-- workspace. Without this trigger an ADMIN of one workspace could insert a
-- coupon or incomplete-order row carrying their own workspace_id and another
-- tenant's store_id.

create or replace function public.enforce_store_scoped_child()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if not exists (
    select 1
    from public.stores s
    where s.id = new.store_id
      and s.workspace_id = new.workspace_id
  ) then
    raise exception 'Store does not belong to this workspace'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

drop trigger if exists store_coupons_validate_store on public.store_coupons;
create trigger store_coupons_validate_store
  before insert or update on public.store_coupons
  for each row execute function public.enforce_store_scoped_child();

drop trigger if exists coupon_redemptions_validate_store on public.coupon_redemptions;
create trigger coupon_redemptions_validate_store
  before insert or update on public.coupon_redemptions
  for each row execute function public.enforce_store_scoped_child();

drop trigger if exists incomplete_orders_validate_store on public.incomplete_orders;
create trigger incomplete_orders_validate_store
  before insert or update on public.incomplete_orders
  for each row execute function public.enforce_store_scoped_child();

-- ---------------------------------------------------------------------------
-- 5. Phone normalisation helper
-- ---------------------------------------------------------------------------
-- Mirrors lib/locale/bd.ts normalizeBdPhone so SQL validation and per-phone
-- counting agree with the form. Returns null for anything that is not a
-- Bangladeshi mobile number.

create or replace function public.normalize_bd_phone(value text)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
declare
  cleaned text;
begin
  if value is null then
    return null;
  end if;

  cleaned := regexp_replace(btrim(value), '[\s()-]', '', 'g');

  if cleaned !~ '^(\+?8801|01)[3-9][0-9]{8}$' then
    return null;
  end if;

  if cleaned like '+%' then
    cleaned := substr(cleaned, 2);
  end if;

  if cleaned like '880%' then
    return '+' || cleaned;
  end if;

  return '+880' || substr(cleaned, 2);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 6. Row level security
-- ---------------------------------------------------------------------------
-- Coupons are store configuration: any member may read them; only ADMIN/OWNER
-- may write (matching store_settings). Incomplete orders follow orders: any
-- member may read, ADMIN/OWNER may mark recovered, captures themselves arrive
-- through the service actor from the public storefront endpoint.

alter table public.store_coupons enable row level security;

create policy "store_coupons_select_member" on public.store_coupons
  for select using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id)
  );

create policy "store_coupons_insert_admin" on public.store_coupons
  for insert with check (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  );

create policy "store_coupons_update_admin" on public.store_coupons
  for update using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  ) with check (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  );

create policy "store_coupons_delete_admin" on public.store_coupons
  for delete using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  );

create policy "store_coupons_service_all" on public.store_coupons
  for all using (public.app_current_actor() = 'service')
  with check (public.app_current_actor() = 'service');

alter table public.coupon_redemptions enable row level security;

create policy "coupon_redemptions_select_member" on public.coupon_redemptions
  for select using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id)
  );

create policy "coupon_redemptions_service_all" on public.coupon_redemptions
  for all using (public.app_current_actor() = 'service')
  with check (public.app_current_actor() = 'service');

alter table public.incomplete_orders enable row level security;

create policy "incomplete_orders_select_member" on public.incomplete_orders
  for select using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id)
  );

create policy "incomplete_orders_update_admin" on public.incomplete_orders
  for update using (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  ) with check (
    public.app_current_actor() = 'user'
    and public.is_workspace_member(workspace_id, 'ADMIN')
  );

create policy "incomplete_orders_service_all" on public.incomplete_orders
  for all using (public.app_current_actor() = 'service')
  with check (public.app_current_actor() = 'service');

-- ---------------------------------------------------------------------------
-- 7. resolve_storefront: expose the WhatsApp number to the public page
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.resolve_storefront(request_hostname text)
 RETURNS TABLE(store_id uuid, workspace_id uuid, store_name text, store_subdomain text, store_currency text, canonical_hostname text, publication_id uuid, document jsonb, schema_version integer, settings jsonb, product jsonb, images jsonb, variants jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select
    s.id as store_id,
    s.workspace_id,
    s.name as store_name,
    s.subdomain as store_subdomain,
    s.currency as store_currency,
    (
      select cd.hostname
      from public.domains cd
      where cd.store_id = s.id
        and cd.is_canonical
        and cd.status = 'ACTIVE'
      limit 1
    ) as canonical_hostname,
    pub.id as publication_id,
    rev.document,
    rev.schema_version,
    jsonb_build_object(
      'tagline', st.tagline,
      'description', st.description,
      'contactEmail', st.contact_email,
      'supportUrl', st.support_url,
      'seoTitle', st.seo_title,
      'seoDescription', st.seo_description,
      'whatsappNumber', st.whatsapp_number
    ) as settings,
    case
      when pr.id is null then null
      else jsonb_build_object(
        'id', pr.id,
        'title', pr.title,
        'summary', pr.summary,
        'description', pr.description,
        'priceMinor', pr.price_minor,
        'compareAtPriceMinor', pr.compare_at_price_minor,
        'currency', pr.currency,
        'availability', pr.availability
      )
    end as product,
    coalesce(
      (
        select jsonb_agg(
                 jsonb_build_object(
                   'storagePath', pi.storage_path,
                   'altText', pi.alt_text,
                   'isPrimary', pi.is_primary
                 )
                 order by pi.is_primary desc, pi.position asc
               )
        from public.product_images pi
        where pi.product_id = pr.id
      ),
      '[]'::jsonb
    ) as images,
    coalesce(
      (
        select jsonb_agg(
                 jsonb_build_object(
                   'id', pv.id,
                   'name', pv.name,
                   'priceMinor', pv.price_minor,
                   'compareAtPriceMinor', pv.compare_at_price_minor
                 )
                 order by pv.position asc, pv.name asc
               )
        from public.product_variants pv
        where pv.product_id = pr.id
          and pv.is_active
      ),
      '[]'::jsonb
    ) as variants
  from public.domains d
  join public.stores s on s.id = d.store_id
  join public.workspaces w on w.id = s.workspace_id
  join public.pages pg on pg.store_id = s.id and pg.key = 'main'
  join public.publications pub
    on pub.id = pg.current_publication_id
   and pub.retired_at is null
  join public.page_revisions rev on rev.id = pub.revision_id
  left join public.store_settings st on st.store_id = s.id
  left join public.products pr on pr.store_id = s.id
  where d.hostname = lower(trim(request_hostname))
    and d.status = 'ACTIVE'
    and s.status = 'PUBLISHED'
    and w.status = 'ACTIVE'
  limit 1;
$function$;

-- ---------------------------------------------------------------------------
-- 8. record_storefront_events: accept WHATSAPP_CLICK
-- ---------------------------------------------------------------------------

alter type public.storefront_event_name add value if not exists 'WHATSAPP_CLICK';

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
    (e.value ->> 'name') in ('PAGE_VIEW', 'VIEW_CONTENT', 'ADD_TO_CART', 'INITIATE_CHECKOUT', 'WHATSAPP_CLICK')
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
$function$;

-- ---------------------------------------------------------------------------
-- 9. create_order: optional coupon applied server-side, atomically
-- ---------------------------------------------------------------------------
-- Replaces the 5-argument signature (not overloads it): keeping both would let
-- a 5-argument call pick the old function and silently ignore a coupon. The
-- coupon row is locked FOR UPDATE before limits are counted, so concurrent
-- checkouts against the same code serialise and cannot both pass max_redemptions
-- or per_phone_limit.

drop function if exists public.create_order(uuid, integer, jsonb, uuid, text);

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
