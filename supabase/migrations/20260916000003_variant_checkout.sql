-- Variants in the checkout.
--
-- A merchant can give a product options with their own prices, and `save_product`
-- has always written them. The storefront never offered them and `create_order`
-- never required one - so every order was priced at the product's base figure,
-- whatever the shopper thought they were buying.
--
-- That is a correctness gap and a price exploit in the same breath: choose the
-- expensive option on the page, post no variant, pay the cheap one.

-- ---------------------------------------------------------------------------
-- 1. The storefront has to know the options exist
-- ---------------------------------------------------------------------------
-- The return type gains a column, so the function is dropped and recreated
-- rather than replaced - which also drops its grants, hence re-granting below.

drop function if exists public.resolve_storefront(text);

create or replace function public.resolve_storefront(request_hostname text)
returns table (
  store_id uuid,
  workspace_id uuid,
  store_name text,
  store_subdomain text,
  store_currency text,
  canonical_hostname text,
  publication_id uuid,
  document jsonb,
  schema_version integer,
  settings jsonb,
  product jsonb,
  images jsonb,
  -- Active options only. A deactivated variant cannot be bought, so offering it
  -- would be a choice the shopper could make and the server would refuse.
  variants jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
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
      'seoDescription', st.seo_description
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
$$;

revoke execute on function public.resolve_storefront(text) from public, authenticated;
grant execute on function public.resolve_storefront(text) to anon, service_role;

-- ---------------------------------------------------------------------------
-- 2. An order must name its option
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
