-- Commerce: customers, orders, payment attempts and the provider event ledger.
--
-- Requirement 15: a store sells one primary product, but it takes many orders.
-- Everything here is tenant-owned, so every table carries workspace_id and is
-- scoped by it in RLS.
--
-- Two rules shape this schema, and both are load-bearing:
--
--   1. An order is a historical record, not a view of current configuration
--      (requirement 15.3). The price, currency, title and variant name are
--      copied into the order when it is created, so editing or deleting the
--      product afterwards cannot rewrite what the shopper agreed to pay.
--   2. The browser is never a source of truth for money or for payment outcome
--      (requirements 16.4 and 25.1). Amounts are derived from the database
--      inside create_order(), and only a verified provider result recorded
--      through a service-role function can move an order to PAID. No table
--      here grants a client an INSERT or UPDATE, so there is no path that
--      lets a browser write a total or claim a payment succeeded.
--
-- Payment attempts and events are for *store checkout* (requirement 16.2).
-- Platform billing - subscription invoices paid by merchants - is a separate
-- ledger in the core project, so the two can never be reconciled against each
-- other by mistake.

-- Order lifecycle (requirement 15.3).
create type public.order_status as enum (
  'DRAFT',
  'PENDING_PAYMENT',
  'PAID',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'REFUND_PENDING',
  'REFUNDED'
);

create type public.payment_attempt_status as enum (
  'CREATED',    -- row exists, provider has not been called yet
  'PENDING',    -- provider issued a redirect and is awaiting the shopper
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'EXPIRED'
);

create type public.outbox_event_status as enum (
  'PENDING',
  'PROCESSING',
  'DELIVERED',
  'FAILED',
  'DEAD_LETTER'
);

-- ---------------------------------------------------------------------------
-- customers
-- ---------------------------------------------------------------------------
-- Requirement 17: customer identity is scoped to a workspace. The same shopper
-- who buys from two merchants is two customers, not one shared record, because
-- neither merchant may learn about the other's relationship with them.
--
-- There is deliberately no store_id here. A shopper's history follows them
-- across every store in the workspace, and a per-store customer list is a
-- filter over orders rather than a second identity.

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- Stored as the shopper typed it.
  email text not null,
  -- The matching key. Generated rather than assigned so the stored value and
  -- the value that decides identity cannot drift apart.
  email_normalized text generated always as (lower(btrim(email))) stored,
  name text,
  phone text,
  -- Merchant-owned annotation. Never shown to the shopper (requirement 17).
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint customers_email_length check (length(email) <= 320),
  constraint customers_name_length check (name is null or length(name) <= 200),
  constraint customers_phone_length check (phone is null or length(phone) <= 40),
  constraint customers_notes_length check (notes is null or length(notes) <= 4000)
);

create trigger customers_set_updated_at
  before update on public.customers
  for each row
  execute function public.set_updated_at();

-- One customer per email address per workspace. This is the constraint that
-- makes "create or update the customer from order data" (requirement 17)
-- safe under concurrent checkouts.
create unique index customers_workspace_email_unique
  on public.customers (workspace_id, email_normalized);

create index customers_workspace_created_idx
  on public.customers (workspace_id, created_at desc);

-- ---------------------------------------------------------------------------
-- orders
-- ---------------------------------------------------------------------------

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  -- SET NULL rather than RESTRICT: a privacy deletion (requirement 17) must be
  -- able to remove the customer record without destroying the financial
  -- record, which requirement 29 says may have to be retained. The order keeps
  -- its own contact snapshot, so nothing it needs is lost.
  customer_id uuid references public.customers (id) on delete set null,
  -- The identifier used in shopper-facing URLs. Opaque and unguessable, so an
  -- order cannot be read by guessing a sequential number.
  public_id text not null
    default ('ord_' || replace(gen_random_uuid()::text, '-', '')),
  status public.order_status not null default 'PENDING_PAYMENT',
  currency text not null,
  -- Historical totals. Never recomputed from the product (requirement 15.3).
  -- total_minor is what the shopper owes; subtotal_minor is the sum of the
  -- line items. They are equal today because shipping and tax do not exist
  -- yet, and they are stored separately so adding either does not require
  -- rewriting paid orders.
  subtotal_minor integer not null,
  total_minor integer not null,
  -- Contact details as given at checkout, snapshotted for the same reason as
  -- the price.
  customer_email text not null,
  customer_name text,
  customer_phone text,
  customer_notes text,
  -- Consent captured with the order (requirement 18.4). Stored rather than
  -- inferred later, because consent is a property of the moment it was given.
  consent jsonb not null default '{}'::jsonb,
  -- The held order slot. Requirement 8.4 wants order limits enforced against
  -- concurrent checkouts, so capacity is reserved when the order is created
  -- and only committed when the order is paid - released if it never is.
  usage_reservation_id uuid references public.usage_reservations (id) on delete set null,
  idempotency_key text not null,
  paid_at timestamptz,
  failed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint orders_public_id_unique unique (public_id),
  constraint orders_idempotency_unique unique (workspace_id, idempotency_key),
  constraint orders_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint orders_subtotal_non_negative check (subtotal_minor >= 0),
  constraint orders_total_non_negative check (total_minor >= 0),
  constraint orders_customer_email_length check (length(customer_email) <= 320),
  constraint orders_customer_name_length
    check (customer_name is null or length(customer_name) <= 200),
  constraint orders_customer_phone_length
    check (customer_phone is null or length(customer_phone) <= 40),
  constraint orders_customer_notes_length
    check (customer_notes is null or length(customer_notes) <= 4000),
  -- A paid order without a timestamp, or a timestamp on an order that was
  -- never paid, both mean the state machine was bypassed. The refund states are
  -- included because a refunded order was paid first, so it keeps its paid_at.
  constraint orders_paid_at_consistent
    check (
      (status in ('PAID', 'PROCESSING', 'COMPLETED', 'REFUND_PENDING', 'REFUNDED'))
      = (paid_at is not null)
    )
);

create index orders_workspace_created_idx
  on public.orders (workspace_id, created_at desc);
create index orders_store_status_idx on public.orders (store_id, status);
create index orders_customer_idx on public.orders (customer_id, created_at desc);
-- The dashboard's default view is "what needs attention": unpaid orders first.
create index orders_workspace_status_idx on public.orders (workspace_id, status);
create index orders_public_id_idx on public.orders (public_id);

create trigger orders_set_updated_at
  before update on public.orders
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- order_items
-- ---------------------------------------------------------------------------
-- One row today (a store sells one product), an array of rows tomorrow. The
-- snapshot columns are NOT NULL and the product reference is nullable, which is
-- what makes an order survive its product being deleted.

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  -- Lineage only, for reporting "what is selling". The order does not depend on
  -- it: deleting the product leaves the row intact with a null reference.
  product_id uuid references public.products (id) on delete set null,
  variant_id uuid references public.product_variants (id) on delete set null,
  title text not null,
  variant_label text,
  quantity integer not null,
  unit_price_minor integer not null,
  line_total_minor integer not null,
  currency text not null,
  created_at timestamptz not null default now(),

  constraint order_items_quantity_positive check (quantity > 0),
  constraint order_items_unit_price_non_negative check (unit_price_minor >= 0),
  constraint order_items_line_total_non_negative check (line_total_minor >= 0),
  -- The line total is arithmetic on the two columns beside it, so a caller
  -- cannot record a total that does not match its own parts.
  constraint order_items_line_total_matches
    check (line_total_minor = unit_price_minor * quantity),
  constraint order_items_currency_format check (currency ~ '^[A-Z]{3}$')
);

create index order_items_order_idx on public.order_items (order_id);
create index order_items_product_idx on public.order_items (product_id);

-- ---------------------------------------------------------------------------
-- order_status_history
-- ---------------------------------------------------------------------------
-- Requirement 15.4: an immutable status history. Append-only by trigger, the
-- same way page revisions are, so a merchant editing an order or a future bug
-- cannot quietly rewrite what happened.

create table public.order_status_history (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  -- Null on the row that opens the history.
  from_status public.order_status,
  to_status public.order_status not null,
  reason text,
  -- Null for system transitions such as a verified payment.
  changed_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),

  constraint order_status_history_transition
    check (from_status is null or from_status <> to_status)
);

create index order_status_history_order_idx
  on public.order_status_history (order_id, created_at);

-- UPDATE only. DELETE stays permitted because these rows are removed by cascade
-- when their order is deleted, and blocking that would make deleting a
-- workspace fail. A client cannot delete one anyway: the only grant on this
-- table is SELECT.
create or replace function public.prevent_order_history_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception 'Order status history is append-only'
    using errcode = 'P0012',
          hint = 'Record a new transition instead of editing this row.';
end;
$$;

create trigger order_status_history_immutable
  before update on public.order_status_history
  for each row
  execute function public.prevent_order_history_mutation();

-- ---------------------------------------------------------------------------
-- payment_attempts
-- ---------------------------------------------------------------------------
-- Requirement 16.3. One row per attempt to collect money for an order, so a
-- shopper who abandons a checkout and comes back produces a new attempt rather
-- than overwriting the evidence of the first.

create table public.payment_attempts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  -- A provider adapter key, not a display name. Which providers a store may
  -- use is enforced by the checkout route against store configuration.
  provider_key text not null,
  -- The provider's own identifier for this payment. Null until the provider has
  -- been called, which is why the uniqueness below is a partial index.
  provider_reference text,
  status public.payment_attempt_status not null default 'CREATED',
  -- Copied from the order at creation. The webhook compares the amount the
  -- provider reports against these two columns, so a forged or mismatched
  -- callback is rejected (requirement 16.4) instead of silently repairing the
  -- order to a different price.
  amount_minor integer not null,
  currency text not null,
  -- Where the provider sends the shopper back to. Both are built by our own
  -- server code, and the scheme is constrained so a misconfiguration cannot
  -- turn the return path into an open redirect.
  return_url text,
  cancel_url text,
  -- Sanitized provider response metadata. Never secrets, never the full payload
  -- (that is payment_events), and never trusted for status.
  provider_metadata jsonb not null default '{}'::jsonb,
  idempotency_key text not null,
  expires_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint payment_attempts_idempotency_unique unique (workspace_id, idempotency_key),
  constraint payment_attempts_amount_non_negative check (amount_minor >= 0),
  constraint payment_attempts_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint payment_attempts_provider_key_format
    check (provider_key ~ '^[a-z][a-z0-9_]{1,39}$'),
  constraint payment_attempts_return_url_scheme
    check (return_url is null or return_url ~ '^https?://'),
  constraint payment_attempts_cancel_url_scheme
    check (cancel_url is null or cancel_url ~ '^https?://')
);

create index payment_attempts_order_idx
  on public.payment_attempts (order_id, created_at desc);
create index payment_attempts_workspace_idx
  on public.payment_attempts (workspace_id, created_at desc);

-- One row per provider-side payment. This is what makes the webhook lookup
-- unambiguous, and what stops two orders from ever claiming the same payment.
create unique index payment_attempts_provider_reference_unique
  on public.payment_attempts (provider_key, provider_reference)
  where provider_reference is not null;

create trigger payment_attempts_set_updated_at
  before update on public.payment_attempts
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- payment_events
-- ---------------------------------------------------------------------------
-- The raw webhook ledger (requirement 16.4): verify, deduplicate, and preserve
-- the payload for a limited audit period. The provider event id is the
-- deduplication key, so a provider retrying a delivery cannot pay an order
-- twice.
--
-- No client ever reads this table. It holds raw provider payloads, which can
-- contain customer data, and requirement 26 asks for that to be masked from
-- anything a user or support tool can browse.

create table public.payment_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  order_id uuid references public.orders (id) on delete set null,
  payment_attempt_id uuid references public.payment_attempts (id) on delete set null,
  provider_key text not null,
  -- The provider's delivery id. Deliberately NOT NULL: an adapter that cannot
  -- produce one must derive a stable value (a payload hash) rather than pass
  -- null, because null here would disable deduplication entirely.
  provider_event_id text not null,
  event_type text,
  payload jsonb not null default '{}'::jsonb,
  -- Set when the event was understood. Null on a stored-but-unmatched delivery,
  -- which is how a provider sending something we do not handle is still
  -- visible to an operator.
  processed_at timestamptz,
  rejection_reason text,
  received_at timestamptz not null default now()
);

create unique index payment_events_provider_event_unique
  on public.payment_events (provider_key, provider_event_id);
create index payment_events_order_idx on public.payment_events (order_id);
create index payment_events_received_idx on public.payment_events (received_at desc);

-- ---------------------------------------------------------------------------
-- tenant_outbox_events
-- ---------------------------------------------------------------------------
-- Requirement 16.4: queue non-critical side effects after the payment state is
-- committed, and requirement 20.1: build reporting from an outbox rather than
-- writing side effects inline. A paid order therefore writes a row here inside
-- the same transaction and lets a consumer do the slow, failure-prone work
-- afterwards - a provider outage or a slow email must never roll back or delay
-- a successful payment.
--
-- The consumer (Cloudflare Queues) is a later phase. Writing the row now is
-- what makes the payment path correct in the meantime: nothing is lost, and the
-- work is not being done inline.

create table public.tenant_outbox_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid references public.stores (id) on delete cascade,
  -- A dotted machine-readable name, e.g. 'order.paid'.
  topic text not null,
  payload jsonb not null default '{}'::jsonb,
  -- Makes an at-least-once consumer safe: the same logical event can be
  -- enqueued twice without being acted on twice (requirement 23).
  idempotency_key text not null,
  status public.outbox_event_status not null default 'PENDING',
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,

  constraint tenant_outbox_events_key_unique unique (workspace_id, idempotency_key),
  constraint tenant_outbox_events_topic_format
    check (topic ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  constraint tenant_outbox_events_attempts_non_negative check (attempts >= 0)
);

create index tenant_outbox_events_pending_idx
  on public.tenant_outbox_events (status, available_at);
