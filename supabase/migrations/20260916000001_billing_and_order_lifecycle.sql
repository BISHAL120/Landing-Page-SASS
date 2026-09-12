-- Two things that only bite once real shoppers and real money are involved.
--
-- 1. An abandoned checkout holds a plan slot forever. `create_order` reserves a
--    slot against `orders.monthly` and only releases it when the order is
--    cancelled - but a shopper who closes the tab on the payment page leaves the
--    order in PENDING_PAYMENT, and nothing ever resolves it. The merchant's
--    allowance shrinks a little with every abandoned cart and they cannot get it
--    back.
--
-- 2. A lapsed subscription keeps full access. Requirement 9.3 wants subscription
--    expiry enforced both by a scheduled job and on each protected request.
--
-- The two are separate concerns that happen to arrive together, so they share a
-- migration rather than a table.

-- ---------------------------------------------------------------------------
-- 1. Abandoned orders
-- ---------------------------------------------------------------------------

/**
 * Cancels orders that were never paid and are old enough that they never will be.
 *
 * Deliberately *not* filtered by the state of the payment attempt. An attempt
 * sits at PENDING from the moment the shopper is handed to the provider until
 * something tells us otherwise, and for an abandoned cart nothing ever does - so
 * excluding orders with a live attempt would exempt exactly the case this exists
 * to clean up.
 *
 * The window is what makes that safe. Provider checkout sessions expire in hours,
 * so an order untouched for a day cannot still be in flight. The remaining risk -
 * a payment confirmed after the order was cancelled - is handled where it
 * happens: `apply_payment_result` raises an operator event rather than letting
 * the money vanish into a cancelled order.
 *
 * Returns how many orders it cancelled, so a scheduled caller can tell "nothing
 * to do" from "the sweep is not reaching anything".
 */
create or replace function public.expire_abandoned_orders(
  p_older_than interval default interval '24 hours'
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate record;
  cancelled integer := 0;
begin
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
$$;

-- The sweeps run as the platform, never as a merchant. A signed-in caller has no
-- reason to cancel anybody's orders, and no way to be trusted with the set of
-- orders it would touch.
revoke execute on function public.expire_abandoned_orders(interval)
  from public, anon, authenticated;
grant execute on function public.expire_abandoned_orders(interval)
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. Subscription expiry
-- ---------------------------------------------------------------------------

/**
 * Whether the plan behind a workspace's subscription costs money.
 *
 * The distinction the whole feature turns on. Every workspace is given a FREE
 * subscription whose period ends at the end of the calendar month - so treating
 * a passed `current_period_end` as a lapse would lock every free merchant out of
 * their dashboard on the first of every month. A free plan does not lapse; there
 * is nothing to pay and nothing to renew.
 *
 * Price is the signal rather than the plan key, so a promotional plan, a
 * super-admin grant, or a future plan at zero cost all behave correctly without
 * this function knowing their names.
 */
create or replace function public.workspace_plan_is_paid(
  target_workspace_id uuid
)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1
    from public.subscriptions s
    join public.plan_prices pr
      on pr.plan_version_id = s.plan_version_id
     and pr.active
    where s.workspace_id = target_workspace_id
      and pr.amount_minor > 0
  );
$$;

/** How long a lapsed paid plan keeps working before it is suspended. */
create or replace function public.subscription_grace_interval()
returns interval
language sql
immutable
as $$
  select interval '3 days';
$$;

/**
 * Whether a workspace should be denied its dashboard.
 *
 * Read by the dashboard on every request, so it does not depend on the scheduled
 * job having run - requirement 9.3 asks for both, and the request-time check is
 * the one that cannot be forgotten.
 *
 * Deliberately says nothing about the storefront. Public stores stay live while a
 * merchant cannot get into their dashboard, which is why this reads the
 * subscription and never the workspace: `is_workspace_member` and
 * `resolve_storefront` both key off the workspace's own status, and suspending
 * that would take the merchant's store down along with their access to it.
 */
create or replace function public.subscription_access_blocked(
  target_workspace_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  blocked boolean;
begin
  -- Granted to authenticated, so it needs the guard every other privileged
  -- function has: without it this would answer for any workspace id a caller
  -- cared to guess, which is a subscription-status oracle for the whole platform.
  perform public.assert_usage_access(target_workspace_id);

  select exists (
    select 1
    from public.subscriptions s
    where s.workspace_id = target_workspace_id
      and (
        s.status in ('SUSPENDED', 'CANCELLED', 'EXPIRED')
        or (
          public.workspace_plan_is_paid(target_workspace_id)
          and s.current_period_end + public.subscription_grace_interval() < now()
        )
      )
  ) into blocked;

  return blocked;
end;
$$;

/**
 * Suspends paid subscriptions whose period ended more than a grace period ago.
 *
 * The scheduled half of requirement 9.3. The request-time check above already
 * denies access; this is what makes the *state* true, so the merchant sees an
 * explanation rather than a workspace that mysteriously refuses to load, and so
 * an operator reading the subscriptions table sees the same thing the app does.
 */
create or replace function public.enforce_subscription_expiry()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  suspended integer := 0;
begin
  update public.subscriptions s
  set status = 'SUSPENDED',
      suspended_at = now()
  where s.status in ('TRIALING', 'ACTIVE', 'PAST_DUE')
    and public.workspace_plan_is_paid(s.workspace_id)
    and s.current_period_end + public.subscription_grace_interval() < now();

  get diagnostics suspended = row_count;

  return suspended;
end;
$$;

revoke execute on function public.enforce_subscription_expiry() from public, anon, authenticated;
grant execute on function public.enforce_subscription_expiry() to service_role;

-- The dashboard reads this as the signed-in merchant, so it has to be callable by
-- them - but only for a workspace they belong to, which is what the guard inside
-- the entitlement chokepoint checks.
revoke execute on function public.subscription_access_blocked(uuid) from public, anon;
grant execute on function public.subscription_access_blocked(uuid) to authenticated, service_role;

-- Internal helpers. Deliberately not granted to authenticated: the dashboard asks
-- `subscription_access_blocked`, which answers for one workspace and checks the
-- caller belongs to it. These two would answer for anything.
revoke execute on function public.workspace_plan_is_paid(uuid) from public, anon, authenticated;
grant execute on function public.workspace_plan_is_paid(uuid) to service_role;

revoke execute on function public.subscription_grace_interval() from public, anon, authenticated;
grant execute on function public.subscription_grace_interval() to service_role;
