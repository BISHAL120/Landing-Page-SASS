-- Row Level Security and privileges for the commerce tables.
--
-- The shape is the same as the store tables, with one important difference:
-- there is no INSERT, UPDATE or DELETE grant anywhere in this file. Every write
-- to an order or a payment goes through a function that validates the store,
-- derives the amount from the database, and checks the caller's membership. A
-- client that could UPDATE an order directly could set its own total or claim
-- its own payment succeeded, so the grant simply does not exist.
--
-- Reading is split the way the permission catalogue splits it: STAFF holds
-- order.view and customer.view, so any member may read orders, line items, the
-- status history and payment attempts. Editing an order's fulfilment is
-- order.manage, which only ADMIN and OWNER hold, and is enforced inside
-- update_order_fulfillment().

alter table public.customers enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_status_history enable row level security;
alter table public.payment_attempts enable row level security;
alter table public.payment_events enable row level security;
alter table public.tenant_outbox_events enable row level security;

-- ---------------------------------------------------------------------------
-- customers
-- ---------------------------------------------------------------------------

create policy "customers_select_member"
  on public.customers
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- Merchant notes are the one field a merchant owns. Insert comes from
-- create_order() and delete from a privacy workflow, so neither is granted.
create policy "customers_update_admin"
  on public.customers
  for update
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'))
  with check (public.is_workspace_member(workspace_id, 'ADMIN'));

-- ---------------------------------------------------------------------------
-- orders
-- ---------------------------------------------------------------------------

create policy "orders_select_member"
  on public.orders
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- No insert, update or delete policy. Creation, payment transitions and
-- fulfilment changes all go through SECURITY DEFINER functions, which is what
-- keeps `status = 'PAID'` reachable only from a verified provider result.

-- ---------------------------------------------------------------------------
-- order_items
-- ---------------------------------------------------------------------------

create policy "order_items_select_member"
  on public.order_items
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- order_status_history
-- ---------------------------------------------------------------------------

create policy "order_status_history_select_member"
  on public.order_status_history
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- payment_attempts
-- ---------------------------------------------------------------------------

create policy "payment_attempts_select_member"
  on public.payment_attempts
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- payment_events and tenant_outbox_events
-- ---------------------------------------------------------------------------
-- Deliberately no policy on either table, for different reasons:
--
--   * payment_events holds raw provider payloads, which can carry customer
--     data. Requirement 26 asks for that to be masked from anything a user or
--     support tool can browse, and nothing in the dashboard needs it - the
--     order already shows the attempt's status.
--
--   * tenant_outbox_events is internal plumbing. Requirement 20.1 wants
--     reporting built from it, not read out of it by a client.
--
-- A table with RLS enabled and no policy denies everyone, so this is the
-- restrictive default rather than an omission. service_role bypasses RLS, and
-- the SECURITY DEFINER functions run as the table owner, which does too.

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
-- Supabase grants ALL on new public tables by default, so revoke first and
-- grant back narrowly.

revoke all on table public.customers from anon, authenticated;
revoke all on table public.orders from anon, authenticated;
revoke all on table public.order_items from anon, authenticated;
revoke all on table public.order_status_history from anon, authenticated;
revoke all on table public.payment_attempts from anon, authenticated;
revoke all on table public.payment_events from anon, authenticated;
revoke all on table public.tenant_outbox_events from anon, authenticated;

grant select, update on table public.customers to authenticated;

grant select on table public.orders to authenticated;
grant select on table public.order_items to authenticated;
grant select on table public.order_status_history to authenticated;
grant select on table public.payment_attempts to authenticated;

-- No grant at all on payment_events or tenant_outbox_events.

-- The project sets auto_expose_new_tables = false, so service_role no longer
-- inherits a blanket grant on tables created after that change. Server code
-- holding the service key is the only writer of these tables.
grant all on table public.customers to service_role;
grant all on table public.orders to service_role;
grant all on table public.order_items to service_role;
grant all on table public.order_status_history to service_role;
grant all on table public.payment_attempts to service_role;
grant all on table public.payment_events to service_role;
grant all on table public.tenant_outbox_events to service_role;

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------
-- Functions are granted to PUBLIC by default, so every one of these is revoked
-- before being granted back.

-- The public checkout path. service_role only: the checkout route runs with the
-- service key after it has checked Turnstile and the rate limit, and neither of
-- those checks can be made from inside a database function. Granting these to
-- `anon` would expose them directly on PostgREST and bypass both.
revoke execute on function public.create_order(uuid, integer, jsonb, uuid, text)
  from public, anon, authenticated;
revoke execute on function public.create_payment_attempt(uuid, text, text, text, text, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.mark_payment_attempt_pending(uuid, text, jsonb)
  from public, anon, authenticated;

grant execute on function public.create_order(uuid, integer, jsonb, uuid, text)
  to service_role;
grant execute on function public.create_payment_attempt(uuid, text, text, text, text, timestamptz)
  to service_role;
grant execute on function public.mark_payment_attempt_pending(uuid, text, jsonb)
  to service_role;

-- The payment outcome. Never reachable by a browser: this is the function that
-- marks an order paid, and requirement 16.4 says only a verified server-side
-- result may do that.
revoke execute on function public.apply_payment_result(text, text, text, text, integer, text, text, jsonb)
  from public, anon, authenticated;

grant execute on function public.apply_payment_result(text, text, text, text, integer, text, text, jsonb)
  to service_role;

-- Merchant-facing. Granted to authenticated because a member calls it from the
-- dashboard; the membership and role check happens inside the function, not in
-- the UI that calls it. Also granted to service_role so operator tooling can
-- use the same validated path rather than writing the table directly.
revoke execute on function public.update_order_fulfillment(uuid, public.order_status, text)
  from public, anon;

grant execute on function public.update_order_fulfillment(uuid, public.order_status, text)
  to authenticated, service_role;
