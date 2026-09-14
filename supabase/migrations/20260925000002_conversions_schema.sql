-- Per-store conversion tracking (requirement 18.4).
--
-- One store may have one independent Meta Pixel and Conversions API
-- configuration. The Pixel id is public - it ships in the storefront HTML - but
-- the Conversions API token is a high-value secret: it can spend the merchant's
-- ad account, so it is encrypted at rest, never selected by a client role, and
-- never returned by an API, page payload, log or support view.
--
-- The pipeline is deliberately split, mirroring the requirement:
--
--   store_conversion_integrations   the credentials, token write-only
--   conversion_events               the server-side conversions we must send
--   conversion_deliveries           one queued delivery per event per provider
--
-- Browser events (PageView, ViewContent, InitiateCheckout, AddToCart) go
-- straight to Meta through the platform-owned Pixel loader on the storefront.
-- The one that matters is `Purchase`: only a verified payment can produce it,
-- so it is emitted server-side from `orders.paid_at` and delivered through the
-- Conversions API. The browser fires the same `event_id` on the thank-you page,
-- and Meta deduplicates the two into one logical conversion.
--
-- Nothing here blocks a storefront, a checkout or a payment. The delivery is a
-- queued side effect with its own retry budget and dead-letter state.

-- ---------------------------------------------------------------------------
-- 1. Types
-- ---------------------------------------------------------------------------

-- Provider-neutral by name. Meta is the only adapter for MVP, but the column,
-- the delivery table and the app contract are keyed so a second provider is a
-- new row and a new adapter rather than a schema change (requirement 18.4).
create type public.conversion_provider as enum ('META');

create type public.conversion_event_name as enum (
  'PAGE_VIEW',
  'VIEW_CONTENT',
  'ADD_TO_CART',
  'INITIATE_CHECKOUT',
  'PURCHASE'
);

create type public.conversion_event_source as enum ('BROWSER', 'SERVER');

-- FAILED is the dead-letter state, reached only after the attempt ceiling. A
-- retryable failure stays PENDING with a backoff, so "failed" always means an
-- operator's attention, never "try again later".
create type public.conversion_delivery_status as enum ('PENDING', 'DELIVERED', 'FAILED');

-- ---------------------------------------------------------------------------
-- 2. The integration
-- ---------------------------------------------------------------------------

create table public.store_conversion_integrations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  provider public.conversion_provider not null default 'META',
  -- Whether the storefront loads the Pixel and whether server events are sent.
  enabled boolean not null default false,
  -- Public. Safe to render into the storefront and to return to the dashboard.
  pixel_id text,
  -- The Conversions API token, encrypted by the application before it is stored.
  -- Write-only: not granted to `authenticated`, so no client read can return it.
  token_ciphertext text,
  -- The last characters of the token, for the dashboard to show *which* token is
  -- configured without revealing it (requirement 18.4: masked configuration).
  token_hint text,
  -- Meta's test-event code, for non-production verification.
  test_event_code text,
  -- The result of the last verification attempt, so a broken token is visible on
  -- the dashboard rather than only in delivery failures.
  last_verified_at timestamptz,
  last_verification_status text,
  last_verification_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- One configuration per store per provider. The upsert depends on it.
  constraint store_conversion_integrations_unique unique (store_id, provider),
  -- Meta pixel ids are numeric. Anchored here as well as in the app so a bad
  -- value cannot be stored by a script that skips validation.
  constraint store_conversion_integrations_pixel_format
    check (pixel_id is null or pixel_id ~ '^[0-9]{5,20}$'),
  constraint store_conversion_integrations_hint_length
    check (token_hint is null or length(token_hint) <= 16),
  constraint store_conversion_integrations_test_code_length
    check (test_event_code is null or length(test_event_code) <= 40),
  constraint store_conversion_integrations_status_length
    check (last_verification_status is null or length(last_verification_status) <= 20),
  constraint store_conversion_integrations_error_length
    check (last_verification_error is null or length(last_verification_error) <= 500),
  -- A store cannot be switched on without a Pixel id: the browser half would
  -- silently do nothing, which reads as "tracking is on" while nothing is sent.
  constraint store_conversion_integrations_enabled_pixel
    check (not enabled or pixel_id is not null)
);

create index store_conversion_integrations_workspace_idx
  on public.store_conversion_integrations (workspace_id);

create trigger store_conversion_integrations_set_updated_at
  before update on public.store_conversion_integrations
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Server-side conversion events
-- ---------------------------------------------------------------------------

-- The conversions the platform must deliver through a provider's server API.
--
-- Only the facts needed to build the event are stored. The customer's contact
-- details are NOT copied here: the adapter reads them from the order at delivery
-- time and hashes them on the way out, so this table never holds matching data,
-- hashed or otherwise (requirement 26).
create table public.conversion_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  name public.conversion_event_name not null,
  source public.conversion_event_source not null,
  -- The stable id shared with the browser's copy of the same conversion. Meta
  -- deduplicates on it, which is what keeps one paid order to one Purchase.
  event_id text not null,
  -- When the conversion happened (payment time for a Purchase), distinct from
  -- when we recorded it.
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  event_source_url text,
  value_minor integer,
  currency text,
  -- The order this conversion came from, when it came from one.
  order_id uuid references public.orders (id) on delete set null,
  -- The consent state at the moment of the event, stored rather than inferred.
  consent jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),

  constraint conversion_events_event_id_length
    check (length(event_id) between 8 and 128),
  constraint conversion_events_url_length
    check (event_source_url is null or length(event_source_url) <= 2048),
  constraint conversion_events_value_non_negative
    check (value_minor is null or value_minor >= 0),
  constraint conversion_events_currency_format
    check (currency is null or currency ~ '^[A-Z]{3}$')
);

-- The dedup that matters: two copies of one conversion - a browser retry, or a
-- refund-and-repay of the same order - record one row.
create unique index conversion_events_store_event_unique
  on public.conversion_events (store_id, event_id);

create index conversion_events_store_received_idx
  on public.conversion_events (store_id, received_at desc);
create index conversion_events_received_idx
  on public.conversion_events (received_at);

-- ---------------------------------------------------------------------------
-- 4. Deliveries
-- ---------------------------------------------------------------------------

-- One queued delivery of one event to one provider.
--
-- The attempt count, backoff and dead-letter state live here rather than on the
-- event, because the same logical conversion could be sent to a second provider
-- later without either resending the other (requirement 18.4: provider-neutral).
create table public.conversion_deliveries (
  id uuid primary key default gen_random_uuid(),
  conversion_event_id uuid not null references public.conversion_events (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  provider public.conversion_provider not null default 'META',
  status public.conversion_delivery_status not null default 'PENDING',
  attempts integer not null default 0,
  -- When a PENDING delivery may next be claimed. Also the lease while it is
  -- being attempted, so a dead consumer's row returns to the queue.
  next_attempt_at timestamptz not null default now(),
  last_error text,
  -- The provider's sanitized response. Never the token, never the request body.
  provider_response jsonb,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint conversion_deliveries_unique unique (conversion_event_id, provider),
  constraint conversion_deliveries_attempts_non_negative check (attempts >= 0),
  constraint conversion_deliveries_error_length
    check (last_error is null or length(last_error) <= 500),
  constraint conversion_deliveries_delivered_state
    check ((status = 'DELIVERED') = (delivered_at is not null))
);

create trigger conversion_deliveries_set_updated_at
  before update on public.conversion_deliveries
  for each row
  execute function public.set_updated_at();

-- The claim walks only what is due, which is a small, hot subset.
create index conversion_deliveries_due_idx
  on public.conversion_deliveries (next_attempt_at)
  where status = 'PENDING';
create index conversion_deliveries_workspace_idx
  on public.conversion_deliveries (workspace_id, status, created_at desc);
create index conversion_deliveries_store_idx
  on public.conversion_deliveries (store_id, created_at desc);
