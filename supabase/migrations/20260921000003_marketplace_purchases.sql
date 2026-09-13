-- The paid marketplace slice (4b).
--
-- `marketplace_purchases` was deliberately left unbuilt, with the PURCHASE
-- entitlement modelled and refused with its own reason so the ledger could
-- arrive without a schema change. This is that arrival.
--
-- Online checkout is still deferred with the rest of platform collection (open
-- decisions 37.6/37.7), so what ships is the ledger plus the operator path that
-- records a purchase already paid for out of band. A recorded purchase writes an
-- active `workspace_library_items` row with source PURCHASE, which the install
-- gate already resolves ahead of a plan — no gate change is needed, because
-- "owned" has always been any active library row.

create type public.marketplace_purchase_status as enum (
  'PENDING', 'PAID', 'REFUNDED', 'VOID'
);

create table public.marketplace_purchases (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  variant_id uuid not null references public.marketplace_variants (id) on delete cascade,
  price_id uuid references public.marketplace_prices (id) on delete set null,
  status public.marketplace_purchase_status not null default 'PENDING',
  amount_minor integer not null default 0,
  currency text not null default 'USD',
  -- The reference an operator or a provider reconciliation matches against.
  reference text,
  reason text,
  purchased_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint marketplace_purchases_amount_non_negative check (amount_minor >= 0),
  constraint marketplace_purchases_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint marketplace_purchases_paid_consistent check (
    (status = 'PAID' and purchased_at is not null)
    or (status <> 'PAID')
  )
);

-- A workspace owns a variant once. Re-buying is not a thing to reconcile; a
-- second attempt is refused rather than recorded.
create unique index marketplace_purchases_one_paid
  on public.marketplace_purchases (workspace_id, variant_id)
  where status = 'PAID';

create index marketplace_purchases_workspace_idx
  on public.marketplace_purchases (workspace_id, created_at desc);

create trigger marketplace_purchases_set_updated_at
  before update on public.marketplace_purchases
  for each row
  execute function public.set_updated_at();

-- Now that the ledger exists, the platform attempt's marketplace reference can
-- be a real foreign key (it was left bare in the billing migration). Cascades,
-- not SET NULL: the attempt table's CHECK requires a target to be present, so a
-- SET NULL update would be rejected and deleting a purchase would fail.
alter table public.platform_payment_attempts
  add constraint platform_payment_attempts_purchase_fk
  foreign key (purchase_id) references public.marketplace_purchases (id)
  on delete cascade;

alter table public.marketplace_purchases enable row level security;
revoke all on table public.marketplace_purchases from anon, authenticated;
grant all on table public.marketplace_purchases to service_role;

/**
 * Records a marketplace purchase an operator has confirmed out of band.
 *
 * Three writes in one transaction: the purchase, a platform payment attempt so
 * the ledger shows it beside subscription payments, and the library row that
 * actually grants the section. The library row is what the install gate reads,
 * so this is the whole of "the workspace now owns it".
 */
create or replace function public.admin_record_marketplace_purchase(
  p_workspace_id uuid,
  p_variant_id uuid,
  p_amount_minor integer,
  p_currency text,
  p_reference text,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  price_row public.marketplace_prices;
  purchase_id uuid;
  purchase_currency text;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A reason is required' using errcode = '22023';
  end if;

  if length(trim(p_reason)) > 500 then
    raise exception 'Keep the reason under 500 characters' using errcode = '22023';
  end if;

  if coalesce(trim(p_reference), '') = '' then
    raise exception 'A purchase reference is required' using errcode = '22023';
  end if;

  if p_amount_minor is null or p_amount_minor < 0 then
    raise exception 'The amount cannot be negative' using errcode = '22023';
  end if;

  if not exists (select 1 from public.workspaces w where w.id = p_workspace_id) then
    raise exception 'Unknown workspace' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.marketplace_variants v where v.id = p_variant_id
  ) then
    raise exception 'Unknown marketplace variant' using errcode = '22023';
  end if;

  select * into price_row
  from public.marketplace_prices p
  where p.variant_id = p_variant_id
    and p.active
    and p.active_to is null
  order by p.created_at desc
  limit 1;

  -- When the catalogue prices the section, the price is the catalogue's, not the
  -- caller's: an operator must not be able to record a $0 (or $999) PAID purchase
  -- for a priced section. With no price on file the amount is the operator's.
  if price_row.id is not null then
    if p_amount_minor <> price_row.amount_minor then
      raise exception 'The amount does not match the section price'
        using errcode = '22023';
    end if;

    purchase_currency := price_row.currency;
  else
    purchase_currency := upper(btrim(coalesce(p_currency, 'USD')));
  end if;

  if purchase_currency = '' then
    raise exception 'A currency is required' using errcode = '22023';
  end if;

  -- The partial unique index is the real guard; this makes the duplicate a clear
  -- domain error rather than a raw 23505.
  insert into public.marketplace_purchases (
    workspace_id, variant_id, price_id, status, amount_minor, currency,
    reference, reason, purchased_at
  )
  values (
    p_workspace_id,
    p_variant_id,
    price_row.id,
    'PAID',
    p_amount_minor,
    purchase_currency,
    trim(p_reference),
    trim(p_reason),
    now()
  )
  on conflict (workspace_id, variant_id) where status = 'PAID' do nothing
  returning id into purchase_id;

  if purchase_id is null then
    raise exception 'This workspace already owns that section' using errcode = '22023';
  end if;

  insert into public.platform_payment_attempts (
    context, workspace_id, purchase_id, provider_key, provider_reference,
    status, amount_minor, currency, idempotency_key, completed_at,
    provider_metadata
  )
  values (
    'MARKETPLACE',
    p_workspace_id,
    purchase_id,
    'manual',
    trim(p_reference),
    'SUCCEEDED',
    p_amount_minor,
    purchase_currency,
    'marketplace:' || purchase_id::text || ':' || md5(trim(p_reference)),
    now(),
    jsonb_build_object('recordedBy', (select auth.uid())::text)
  )
  on conflict (idempotency_key) do nothing;

  -- Upgrade an existing row rather than doing nothing: if the workspace already
  -- holds the section by GRANT, leaving the source as GRANT would let a later
  -- revoke strip access the workspace has paid for.
  insert into public.workspace_library_items (
    workspace_id, variant_id, source, source_id, reason, granted_by
  )
  values (
    p_workspace_id,
    p_variant_id,
    'PURCHASE',
    purchase_id::text,
    trim(p_reason),
    (select auth.uid())
  )
  on conflict (workspace_id, variant_id) where status = 'ACTIVE'
  do update set
    source = 'PURCHASE',
    source_id = excluded.source_id,
    reason = excluded.reason,
    granted_by = excluded.granted_by,
    acquired_at = now();

  perform public.record_platform_audit(
    'marketplace.purchase_recorded',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object(
      'purchaseId', purchase_id::text,
      'variantId', p_variant_id::text,
      'amountMinor', p_amount_minor,
      'currency', purchase_currency,
      'reference', trim(p_reference),
      'reason', trim(p_reason)
    )
  );

  return purchase_id;
end;
$$;

revoke execute on function public.admin_record_marketplace_purchase(
  uuid, uuid, integer, text, text, text
) from public, anon;
grant execute on function public.admin_record_marketplace_purchase(
  uuid, uuid, integer, text, text, text
) to authenticated, service_role;
