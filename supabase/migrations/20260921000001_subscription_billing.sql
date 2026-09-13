-- Platform billing: invoices, the platform payment ledger, and the offline path.
--
-- Until now the platform owned subscriptions but not money: `enforce_subscription_expiry`
-- could suspend a lapsed plan, and nothing could make it active again. This adds
-- the missing half — an invoice ledger, a platform-scoped payment ledger, and the
-- state transitions that turn a payment into a renewed period.
--
-- Deliberately a SEPARATE ledger from the store checkout pipeline. `payment_attempts`
-- is order-scoped (`store_id`/`order_id NOT NULL`) and live; giving it a `context`
-- column would mean touching the working checkout path, so the platform gets its
-- own tables instead (requirement 16.2: separate credentials, ledgers, permissions
-- and reporting per context; requirement 24.1: PlatformPaymentAttempt).
--
-- Online card collection is deferred pending open decisions 37.6/37.7. What ships
-- here is the offline/manual path an operator uses today, and the state machine an
-- adapter will reuse when a provider is chosen — nothing invents a "success" from
-- a browser redirect.

-- ---------------------------------------------------------------------------
-- 1. Schema
-- ---------------------------------------------------------------------------

create type public.invoice_status as enum ('OPEN', 'PAID', 'VOID');

create type public.platform_payment_context as enum ('PLATFORM_BILLING', 'MARKETPLACE');

-- The renewal cadence has to live on the subscription: a plan can carry both a
-- monthly and a yearly price, and which one a subscriber bought is not derivable
-- from the plan version alone. Defaulted so existing rows are valid.
alter table public.subscriptions
  add column billing_interval public.plan_interval not null default 'MONTHLY';

create table public.subscription_invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  subscription_id uuid not null references public.subscriptions (id) on delete cascade,
  -- Human-facing, per workspace. Generated under an advisory lock so two
  -- concurrent invoices cannot take the same number.
  number text not null,
  status public.invoice_status not null default 'OPEN',
  currency text not null,
  subtotal_minor integer not null default 0,
  discount_minor integer not null default 0,
  total_minor integer not null default 0,
  period_start timestamptz not null,
  period_end timestamptz not null,
  issued_at timestamptz not null default now(),
  due_at timestamptz,
  paid_at timestamptz,
  -- How it was settled: 'MANUAL' for an operator-recorded offline payment, and a
  -- provider key once online collection exists. The reference is what an operator
  -- or a reconciliation job matches against a bank statement.
  paid_source text,
  paid_reference text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- One invoice per billing period: this is what makes creating one idempotent.
  constraint subscription_invoices_period_unique unique (subscription_id, period_start),
  constraint subscription_invoices_number_unique unique (workspace_id, number),
  constraint subscription_invoices_period_valid check (period_end > period_start),
  constraint subscription_invoices_amounts_non_negative
    check (subtotal_minor >= 0 and discount_minor >= 0 and total_minor >= 0),
  constraint subscription_invoices_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint subscription_invoices_paid_consistent check (
    (status = 'PAID' and paid_at is not null)
    or (status <> 'PAID' and paid_at is null)
  )
);

create index subscription_invoices_workspace_idx
  on public.subscription_invoices (workspace_id, status);
-- At most one open invoice per subscription. Without this a sweep in arrears
-- mints a fresh invoice on every run, because the anchor moves with `now()`.
create unique index subscription_invoices_one_open
  on public.subscription_invoices (subscription_id)
  where status = 'OPEN';

create trigger subscription_invoices_set_updated_at
  before update on public.subscription_invoices
  for each row
  execute function public.set_updated_at();

-- Requirement 16.3: one row per attempt to collect money, so history is evidence
-- rather than an overwritten field. An offline payment writes one too, which is
-- what lets the operator ledger show manual and (later) online payments together.
create table public.platform_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  context public.platform_payment_context not null,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- Cascades, not SET NULL: the table's CHECK requires a target to be present,
  -- and a SET NULL would fire an UPDATE that the CHECK rejects — so deleting an
  -- invoice (or a purchase) would fail outright.
  invoice_id uuid references public.subscription_invoices (id) on delete cascade,
  -- Marketplace purchases arrive in a later migration; the column is here so the
  -- attempt shape does not change when they do.
  purchase_id uuid,
  provider_key text not null,
  provider_reference text,
  provider_transaction_id text,
  status public.payment_attempt_status not null default 'CREATED',
  amount_minor integer not null,
  currency text not null,
  idempotency_key text not null,
  return_url text,
  cancel_url text,
  provider_metadata jsonb not null default '{}'::jsonb,
  expires_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint platform_payment_attempts_idempotency_unique unique (idempotency_key),
  constraint platform_payment_attempts_amount_non_negative check (amount_minor >= 0),
  constraint platform_payment_attempts_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint platform_payment_attempts_provider_key_format
    check (provider_key ~ '^[a-z][a-z0-9_]{1,39}$'),
  constraint platform_payment_attempts_target_present check (
    (context = 'PLATFORM_BILLING' and invoice_id is not null)
    or (context = 'MARKETPLACE' and purchase_id is not null)
  )
);

-- Provider references are unique per workspace *and context*: two merchants
-- handing over the same bank reference must not collide, and one transfer that
-- covers both a subscription invoice and a marketplace purchase must be
-- recordable in each ledger without a duplicate-key error.
create unique index platform_payment_attempts_reference_unique
  on public.platform_payment_attempts (workspace_id, context, provider_key, provider_reference)
  where provider_reference is not null;
create index platform_payment_attempts_invoice_idx
  on public.platform_payment_attempts (invoice_id, created_at desc);
create index platform_payment_attempts_workspace_idx
  on public.platform_payment_attempts (workspace_id, created_at desc);

create trigger platform_payment_attempts_set_updated_at
  before update on public.platform_payment_attempts
  for each row
  execute function public.set_updated_at();

-- The raw-callback ledger for online collection (requirement 16.4). Unused until
-- a provider is wired, but created now so the dedup key exists in the schema the
-- adapter will target.
create table public.platform_payment_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  attempt_id uuid references public.platform_payment_attempts (id) on delete set null,
  provider_key text not null,
  provider_event_id text not null,
  event_type text,
  payload jsonb not null default '{}'::jsonb,
  processed_at timestamptz,
  rejection_reason text,
  received_at timestamptz not null default now()
);

create unique index platform_payment_events_provider_event_unique
  on public.platform_payment_events (provider_key, provider_event_id);
create index platform_payment_events_received_idx
  on public.platform_payment_events (received_at desc);

-- ---------------------------------------------------------------------------
-- 2. Row Level Security
-- ---------------------------------------------------------------------------
-- No client policy on purpose: these hold money state, and the browser has no
-- business reading another workspace's ledger. Operators read them through the
-- service client behind `requirePlatformAdmin()`, and a merchant reads their own
-- summary through the guarded function below.

alter table public.subscription_invoices enable row level security;
alter table public.platform_payment_attempts enable row level security;
alter table public.platform_payment_events enable row level security;

revoke all on table public.subscription_invoices from anon, authenticated;
revoke all on table public.platform_payment_attempts from anon, authenticated;
revoke all on table public.platform_payment_events from anon, authenticated;

grant all on table public.subscription_invoices to service_role;
grant all on table public.platform_payment_attempts to service_role;
grant all on table public.platform_payment_events to service_role;

-- ---------------------------------------------------------------------------
-- 3. Invoice creation
-- ---------------------------------------------------------------------------

/**
 * Creates the invoice covering one billing period, idempotently.
 *
 * The price is snapshotted from the plan version at the moment of issue: an
 * invoice is a record of what was owed, so a later price change must not rewrite
 * it. Amounts come from the active price for the subscription's own interval, so
 * a subscriber on the yearly price is billed yearly.
 */
create or replace function public.create_subscription_invoice(
  target_subscription_id uuid,
  target_period_start timestamptz,
  target_period_end timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  subscription_row public.subscriptions;
  price_row public.plan_prices;
  invoice_id uuid;
  existing_status public.invoice_status;
  sequence_number integer;
begin
  if target_period_start is null
     or target_period_end is null
     or target_period_end <= target_period_start then
    raise exception 'The billing period is not valid' using errcode = '22023';
  end if;

  select * into subscription_row
  from public.subscriptions s
  where s.id = target_subscription_id;

  if subscription_row.id is null then
    raise exception 'Unknown subscription' using errcode = '22023';
  end if;

  -- Serialise number allocation and the exists-check for this subscription.
  perform pg_advisory_xact_lock(
    hashtext('subscription-invoice:' || subscription_row.id::text)
  );

  -- An unpaid invoice already covers this subscription. Return it rather than
  -- minting a second: in arrears the anchor follows `now()`, so without this a
  -- sweep would add one overlapping invoice every run.
  select i.id into invoice_id
  from public.subscription_invoices i
  where i.subscription_id = subscription_row.id
    and i.status = 'OPEN'
  order by i.period_start
  limit 1;

  if invoice_id is not null then
    return invoice_id;
  end if;

  select i.id, i.status into invoice_id, existing_status
  from public.subscription_invoices i
  where i.subscription_id = subscription_row.id
    and i.period_start = target_period_start;

  if invoice_id is not null then
    if existing_status = 'VOID' then
      raise exception 'An invoice for this period was voided' using errcode = '22023';
    end if;

    return invoice_id;
  end if;

  select * into price_row
  from public.plan_prices p
  where p.plan_version_id = subscription_row.plan_version_id
    and p.active
    and p.interval = subscription_row.billing_interval
  order by p.amount_minor desc
  limit 1;

  if price_row.id is null then
    -- No price for the chosen interval: fall back to any active price so the
    -- invoice still records a real amount rather than a fabricated zero.
    select * into price_row
    from public.plan_prices p
    where p.plan_version_id = subscription_row.plan_version_id
      and p.active
    order by p.interval, p.amount_minor desc
    limit 1;
  end if;

  -- Max suffix, not a row count: a deleted invoice must not let the next one
  -- reuse its number, which the (workspace_id, number) unique would then reject.
  select coalesce(
    max(nullif(regexp_replace(i.number, '^.*-', ''), '')::integer), 0
  ) + 1
  into sequence_number
  from public.subscription_invoices i
  where i.workspace_id = subscription_row.workspace_id;

  insert into public.subscription_invoices (
    workspace_id, subscription_id, number, status, currency,
    subtotal_minor, discount_minor, total_minor,
    period_start, period_end, issued_at, due_at
  )
  values (
    subscription_row.workspace_id,
    subscription_row.id,
    'INV-' || to_char(now(), 'YYYYMM') || '-' || lpad(sequence_number::text, 4, '0'),
    'OPEN',
    coalesce(price_row.currency, 'USD'),
    coalesce(price_row.amount_minor, 0),
    0,
    coalesce(price_row.amount_minor, 0),
    target_period_start,
    target_period_end,
    now(),
    target_period_start
  )
  on conflict (subscription_id, period_start) do nothing
  returning id into invoice_id;

  if invoice_id is null then
    select i.id into invoice_id
    from public.subscription_invoices i
    where i.subscription_id = subscription_row.id
      and i.period_start = target_period_start;
  end if;

  return invoice_id;
end;
$$;

/**
 * Opens the next renewal invoice for a paid workspace, if it needs one.
 *
 * Anchored on `greatest(current_period_end, now())` so a subscription that has
 * already lapsed gets an invoice for the period starting now, rather than one for
 * a stale period that would leave it lapsed the moment it was paid.
 */
create or replace function public.ensure_renewal_invoice(
  target_workspace_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  subscription_row public.subscriptions;
  -- Prefixed so they cannot be mistaken for the same-named invoice columns,
  -- which plpgsql only resolves at execution time ("column reference is
  -- ambiguous") rather than when the function is created.
  v_period_start timestamptz;
  v_period_end timestamptz;
  existing_id uuid;
begin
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
$$;

/**
 * Opens the next renewal invoice for every paid workspace.
 *
 * The scheduled half: called from the maintenance sweep so a merchant sees an
 * invoice to pay before the plan lapses, rather than discovering the lapse only
 * when the dashboard closes. Returns how many workspaces now have an open
 * invoice, so a caller can tell "nothing to do" from "the sweep is broken".
 */
create or replace function public.ensure_renewal_invoices()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate record;
  prepared integer := 0;
begin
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
$$;

-- ---------------------------------------------------------------------------
-- 4. Paying an invoice
-- ---------------------------------------------------------------------------

/**
 * The single place an invoice becomes paid and a subscription becomes active.
 *
 * Both the manual path today and a provider callback later must go through here,
 * so there is exactly one definition of what "paid" means: the invoice flips,
 * the period is extended, suspension is cleared, and the notification is queued.
 * Idempotent — a second call for a paid invoice is a no-op, which is what makes a
 * retried callback safe.
 */
create or replace function public.mark_invoice_paid(
  target_invoice_id uuid,
  reported_amount_minor integer,
  reported_currency text,
  reported_reference text,
  reported_source text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  invoice_row public.subscription_invoices;
begin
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
$$;

-- ---------------------------------------------------------------------------
-- 5. Operator actions
-- ---------------------------------------------------------------------------

/**
 * Records an offline payment an operator has already verified out of band.
 *
 * This is not a "mark as paid" button: it demands a reference an operator can be
 * held to, writes a payment attempt so the ledger shows the same shape as a
 * provider payment, and refuses an amount that disagrees with the invoice.
 */
create or replace function public.admin_record_manual_payment(
  p_invoice_id uuid,
  p_amount_minor integer,
  p_reference text,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  invoice_row public.subscription_invoices;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A reason is required' using errcode = '22023';
  end if;

  if coalesce(trim(p_reference), '') = '' then
    raise exception 'A payment reference is required' using errcode = '22023';
  end if;

  if length(trim(p_reason)) > 500 then
    raise exception 'Keep the reason under 500 characters' using errcode = '22023';
  end if;

  -- Locked so two operators recording the same invoice cannot both write a
  -- SUCCEEDED attempt before either pays it.
  select * into invoice_row
  from public.subscription_invoices i
  where i.id = p_invoice_id
  for update;

  if invoice_row.id is null then
    raise exception 'Unknown invoice' using errcode = '22023';
  end if;

  if invoice_row.status = 'PAID' then
    raise exception 'That invoice is already paid' using errcode = '22023';
  end if;

  if invoice_row.status = 'VOID' then
    raise exception 'That invoice was voided' using errcode = '22023';
  end if;

  insert into public.platform_payment_attempts (
    context, workspace_id, invoice_id, provider_key, provider_reference,
    status, amount_minor, currency, idempotency_key, completed_at,
    provider_metadata
  )
  values (
    'PLATFORM_BILLING',
    invoice_row.workspace_id,
    invoice_row.id,
    'manual',
    trim(p_reference),
    'SUCCEEDED',
    p_amount_minor,
    invoice_row.currency,
    'manual:' || invoice_row.id::text || ':' || md5(trim(p_reference)),
    now(),
    jsonb_build_object('recordedBy', (select auth.uid())::text)
  )
  on conflict (idempotency_key) do nothing;

  perform public.mark_invoice_paid(
    invoice_row.id,
    p_amount_minor,
    invoice_row.currency,
    trim(p_reference),
    'MANUAL'
  );

  perform public.record_platform_audit(
    'billing.manual_payment',
    'workspace',
    invoice_row.workspace_id::text,
    jsonb_build_object(
      'invoiceId', invoice_row.id::text,
      'invoiceNumber', invoice_row.number,
      'amountMinor', invoice_row.total_minor,
      'currency', invoice_row.currency,
      'reference', trim(p_reference),
      'reason', trim(p_reason)
    )
  );
end;
$$;

/** Issues the next renewal invoice now, for an operator taking a payment by hand. */
create or replace function public.admin_issue_invoice(
  p_workspace_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  invoice_id uuid;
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

  if not exists (select 1 from public.workspaces w where w.id = p_workspace_id) then
    raise exception 'Unknown workspace' using errcode = '22023';
  end if;

  invoice_id := public.ensure_renewal_invoice(p_workspace_id);

  if invoice_id is null then
    raise exception 'This workspace has no paid subscription to invoice'
      using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'billing.invoice_issued',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object('invoiceId', invoice_id::text, 'reason', trim(p_reason))
  );

  return invoice_id;
end;
$$;

/**
 * Restores access until a period an operator chooses.
 *
 * Cancellation is scheduled rather than immediate: it records when the plan will
 * lapse and leaves `status` alone, so access continues to the end of what was
 * paid for and the normal expiry sweep is what finally suspends it. That matches
 * requirement 9.x — a cancellation is not a refund of time already bought.
 */
create or replace function public.admin_cancel_subscription(
  p_workspace_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  subscription_row public.subscriptions;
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

  select * into subscription_row
  from public.subscriptions s
  where s.workspace_id = p_workspace_id;

  if subscription_row.id is null then
    raise exception 'Unknown subscription' using errcode = '22023';
  end if;

  update public.subscriptions
  set cancelled_at = now(),
      cancellation_effective_at = coalesce(
        current_period_end, now()
      )
  where id = subscription_row.id;

  perform public.record_platform_audit(
    'billing.subscription_cancelled',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object(
      'cancelsAt', coalesce(subscription_row.current_period_end, now()),
      'reason', trim(p_reason)
    )
  );
end;
$$;

create or replace function public.admin_reactivate_subscription(
  p_workspace_id uuid,
  p_period_end timestamptz,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  subscription_row public.subscriptions;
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

  if p_period_end is null or p_period_end <= now() then
    raise exception 'The new period end must be in the future'
      using errcode = '22023';
  end if;

  select * into subscription_row
  from public.subscriptions s
  where s.workspace_id = p_workspace_id;

  if subscription_row.id is null then
    raise exception 'Unknown subscription' using errcode = '22023';
  end if;

  update public.subscriptions
  set status = 'ACTIVE',
      suspended_at = null,
      grace_ends_at = null,
      cancelled_at = null,
      cancellation_effective_at = null,
      current_period_end = greatest(current_period_end, p_period_end)
  where id = subscription_row.id;

  perform public.record_platform_audit(
    'billing.subscription_reactivated',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object(
      'periodEnd', p_period_end,
      'reason', trim(p_reason)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Merchant read
-- ---------------------------------------------------------------------------

/**
 * A workspace's billing state, for its own members.
 *
 * The tables are service-role only, so the merchant-facing billing page reads
 * this instead: the access guard is the same one the entitlement chokepoint uses,
 * which means a caller can only ever ask about a workspace they belong to.
 */
create or replace function public.subscription_billing_summary(
  target_workspace_id uuid
)
returns table (
  status public.subscription_status,
  billing_interval public.plan_interval,
  current_period_end timestamptz,
  cancels_at timestamptz,
  plan_name text,
  next_invoice_id uuid,
  next_invoice_number text,
  next_amount_minor integer,
  next_currency text,
  next_due_at timestamptz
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
    s.status,
    s.billing_interval,
    s.current_period_end,
    s.cancellation_effective_at,
    p.name,
    i.id,
    i.number,
    i.total_minor,
    i.currency,
    i.due_at
  from public.subscriptions s
  left join public.plan_versions pv on pv.id = s.plan_version_id
  left join public.plans p on p.id = pv.plan_id
  left join lateral (
    select inv.*
    from public.subscription_invoices inv
    where inv.subscription_id = s.id
      and inv.status = 'OPEN'
    order by inv.period_start
    limit 1
  ) i on true
  where s.workspace_id = target_workspace_id;
end;
$$;

/** A workspace's invoices, for its own members. Guarded the same way as the summary. */
create or replace function public.workspace_invoices(
  target_workspace_id uuid
)
returns table (
  id uuid,
  number text,
  status public.invoice_status,
  currency text,
  total_minor integer,
  period_start timestamptz,
  period_end timestamptz,
  issued_at timestamptz,
  due_at timestamptz,
  paid_at timestamptz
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
    i.id, i.number, i.status, i.currency, i.total_minor,
    i.period_start, i.period_end, i.issued_at, i.due_at, i.paid_at
  from public.subscription_invoices i
  where i.workspace_id = target_workspace_id
  order by i.period_start desc
  limit 50;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Privileges
-- ---------------------------------------------------------------------------

-- Internal: reached by the guarded functions above, never by a client.
revoke execute on function public.create_subscription_invoice(uuid, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.create_subscription_invoice(uuid, timestamptz, timestamptz)
  to service_role;

revoke execute on function public.ensure_renewal_invoice(uuid)
  from public, anon, authenticated;
grant execute on function public.ensure_renewal_invoice(uuid)
  to service_role;

revoke execute on function public.mark_invoice_paid(uuid, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.mark_invoice_paid(uuid, integer, text, text, text)
  to service_role;

revoke execute on function public.ensure_renewal_invoices()
  from public, anon, authenticated;
grant execute on function public.ensure_renewal_invoices()
  to service_role;

revoke execute on function public.admin_record_manual_payment(uuid, integer, text, text)
  from public, anon;
grant execute on function public.admin_record_manual_payment(uuid, integer, text, text)
  to authenticated, service_role;

revoke execute on function public.admin_issue_invoice(uuid, text)
  from public, anon;
grant execute on function public.admin_issue_invoice(uuid, text)
  to authenticated, service_role;

revoke execute on function public.admin_cancel_subscription(uuid, text)
  from public, anon;
grant execute on function public.admin_cancel_subscription(uuid, text)
  to authenticated, service_role;

revoke execute on function public.admin_reactivate_subscription(uuid, timestamptz, text)
  from public, anon;
grant execute on function public.admin_reactivate_subscription(uuid, timestamptz, text)
  to authenticated, service_role;

revoke execute on function public.subscription_billing_summary(uuid)
  from public, anon;
grant execute on function public.subscription_billing_summary(uuid)
  to authenticated, service_role;

revoke execute on function public.workspace_invoices(uuid)
  from public, anon;
grant execute on function public.workspace_invoices(uuid)
  to authenticated, service_role;
