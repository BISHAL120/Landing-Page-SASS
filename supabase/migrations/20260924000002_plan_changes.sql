-- Choosing a plan: at sign-up, and later from the dashboard.
--
-- Until now the only writer of `subscriptions.plan_version_id` was
-- `initialize_workspace_entitlements`, which `create_workspace` always called
-- with `'FREE'`. The catalogue, the prices and the entitlement matrix were all
-- real; there was simply no way for anybody to pick one.
--
-- One function does the changing, so the rules live in one place:
--
--   * a paid plan starts on a 14-day trial, with the plan's real entitlements and
--     an invoice for the first paid period;
--   * moving up applies immediately;
--   * moving down is scheduled to the end of the period already paid for, so
--     nobody loses time they have paid for by clicking the wrong button;
--   * upgrading during a period already paid for adds the unused days to the end
--     of the new period rather than billing a prorated difference. That is a
--     deliberate simplification of the money - it favours the merchant and needs
--     no second kind of invoice - and it is stated plainly in the UI.
--
-- It does not touch `enforce_subscription_expiry` or `subscription_access_blocked`:
-- both already gate on `workspace_plan_is_paid()`, so a trial on a paid plan
-- expires through the machinery that ships, and a free workspace never does.

-- ---------------------------------------------------------------------------
-- 1. How long a trial lasts
-- ---------------------------------------------------------------------------

create or replace function public.subscription_trial_days()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 14;
$$;

revoke execute on function public.subscription_trial_days() from public, anon;
grant execute on function public.subscription_trial_days() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. A scheduled downgrade needs somewhere to live
-- ---------------------------------------------------------------------------

-- The change is held rather than applied: a downgrade that took effect on the
-- click would take away a period the merchant has already paid for.
--
-- `scheduled_plan_version_id` is deliberately NOT a foreign key. `subscriptions`
-- already references `plan_versions` through `plan_version_id`, and a second
-- reference makes every embedded `subscriptions(plan_versions(...))` ambiguous -
-- PostgREST then refuses the request rather than guessing. Several reads in the
-- app embed it that way, and a dangling id here is a far smaller problem: it is
-- only ever written from `published_plan_version()`, and the sweep clears it.
alter table public.subscriptions
  add column scheduled_plan_version_id uuid,
  add column scheduled_change_at timestamptz,
  add column scheduled_interval public.plan_interval;

comment on column public.subscriptions.scheduled_plan_version_id is
  'A downgrade waiting for current_period_end. Applied by apply_scheduled_plan_changes().';

-- Both columns move together or not at all.
alter table public.subscriptions
  add constraint subscriptions_scheduled_complete
    check (
      (scheduled_plan_version_id is null) = (scheduled_change_at is null)
    );

-- ---------------------------------------------------------------------------
-- 3. The plan a workspace is on, and what it would cost to move
-- ---------------------------------------------------------------------------

/**
 * The active price for a plan version and interval: the amount and the currency
 * it is charged in.
 *
 * Currency comes from the row rather than a literal, so the whole catalogue
 * cannot drift from the invoice that quotes it.
 */
create or replace function public.plan_price(
  target_plan_version_id uuid,
  target_interval public.plan_interval
)
returns table (amount_minor integer, currency text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.amount_minor, p.currency
  from public.plan_prices p
  where p.plan_version_id = target_plan_version_id
    and p.interval = target_interval
    and p.active
  order by p.amount_minor desc
  limit 1;
$$;

/**
 * The newest published version of a plan.
 *
 * Raises rather than returning null: every caller is choosing a plan to move
 * onto, and a missing plan is a configuration fault, not a state to carry on
 * from.
 */
create or replace function public.published_plan_version(target_plan_key text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  resolved uuid;
begin
  select pv.id into resolved
  from public.plans p
  join public.plan_versions pv on pv.plan_id = p.id
  where p.key = target_plan_key
    and pv.lifecycle = 'PUBLISHED'
  order by pv.version desc
  limit 1;

  if resolved is null then
    raise exception 'No published plan version for %', target_plan_key
      using errcode = 'P0009';
  end if;

  return resolved;
end;
$$;

/**
 * Points a subscription's open invoice at a plan and a period.
 *
 * One place for a rule that is easy to get wrong twice. The open invoice is
 * *amended* rather than voided and re-issued, because `create_subscription_invoice`
 * refuses to re-invoice a period whose invoice was voided - a good rule for a
 * period somebody may have paid against, and one that would have made an upgrade
 * out of a trial fail. With no open invoice to amend, one is created.
 *
 * The amount always comes from the plan version and interval it was handed, so
 * the invoice cannot quote a plan the subscription is no longer on.
 */
create or replace function public.set_subscription_invoice(
  target_subscription_id uuid,
  target_plan_version_id uuid,
  target_interval public.plan_interval,
  target_period_start timestamptz,
  target_period_end timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  price_amount integer;
  price_currency text;
  existing_id uuid;
begin
  select pp.amount_minor, pp.currency
  into price_amount, price_currency
  from public.plan_price(target_plan_version_id, target_interval) pp;

  if price_amount is null then
    raise exception 'This plan has no active price for %', target_interval
      using errcode = 'P0009';
  end if;

  update public.subscription_invoices i
  set period_start = target_period_start,
      period_end = target_period_end,
      currency = price_currency,
      subtotal_minor = price_amount,
      discount_minor = 0,
      total_minor = price_amount,
      issued_at = now(),
      due_at = target_period_start
  where i.subscription_id = target_subscription_id
    and i.status = 'OPEN'
  returning i.id into existing_id;

  if existing_id is null then
    existing_id := public.create_subscription_invoice(
      target_subscription_id,
      target_period_start,
      target_period_end
    );
  end if;

  return existing_id;
end;
$$;

/** Cancels an open invoice, for a period the merchant has decided not to buy. */
create or replace function public.void_open_subscription_invoice(
  target_subscription_id uuid
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.subscription_invoices i
  set status = 'VOID'
  where i.subscription_id = target_subscription_id
    and i.status = 'OPEN';
$$;

-- ---------------------------------------------------------------------------
-- 4. The change itself
-- ---------------------------------------------------------------------------

/**
 * Moves a workspace onto a plan, now or at the end of the period it has paid
 * for.
 *
 * Authorization is membership at ADMIN or above, checked here rather than in the
 * page that calls it: this is reachable from a server action, and a page-level
 * check is not a boundary.
 */
create or replace function public.change_workspace_plan(
  target_workspace_id uuid,
  target_plan_key text,
  target_interval public.plan_interval default 'MONTHLY'
)
returns table (
  outcome text,
  status public.subscription_status,
  invoice_id uuid,
  amount_minor integer,
  effective_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  subscription_row public.subscriptions;
  target_version_id uuid;
  target_sort integer;
  current_sort integer;
  starting_trial boolean;
  credit_days integer := 0;
  period_length interval;
  period_start timestamptz;
  period_end timestamptz;
  invoice_start timestamptz;
  invoice_end timestamptz;
  new_status public.subscription_status;
  price_minor integer;
  new_invoice_id uuid;
begin
  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not allowed to change this workspace''s plan'
      using errcode = '42501';
  end if;

  select * into subscription_row
  from public.subscriptions s
  where s.workspace_id = target_workspace_id
  for update;

  if subscription_row.id is null then
    raise exception 'This workspace has no subscription' using errcode = '22023';
  end if;

  target_version_id := public.published_plan_version(upper(btrim(target_plan_key)));

  select p.sort_order into target_sort
  from public.plan_versions pv
  join public.plans p on p.id = pv.plan_id
  where pv.id = target_version_id;

  select p.sort_order into current_sort
  from public.plan_versions pv
  join public.plans p on p.id = pv.plan_id
  where pv.id = subscription_row.plan_version_id;

  -- -------------------------------------------------------------------------
  -- Nothing to do
  -- -------------------------------------------------------------------------
  if target_version_id = subscription_row.plan_version_id
    and target_interval = subscription_row.billing_interval
    and subscription_row.scheduled_plan_version_id is null
  then
    return query select
      'UNCHANGED'::text,
      subscription_row.status,
      null::uuid,
      null::integer,
      subscription_row.current_period_end;

    return;
  end if;

  -- -------------------------------------------------------------------------
  -- Downwards: hold it until the period they paid for runs out
  -- -------------------------------------------------------------------------
  if target_sort < current_sort and public.workspace_plan_is_paid(target_workspace_id) then
    update public.subscriptions s
    set scheduled_plan_version_id = target_version_id,
        scheduled_change_at = s.current_period_end,
        scheduled_interval = target_interval
    where s.id = subscription_row.id;

    -- The invoice for the period they have just declined stops being payable
    -- immediately: the change lands at the period end, but from now on paying it
    -- would buy a period at a plan they have asked to leave. Changing their mind
    -- re-opens it, because an upgrade amends the open invoice or creates one.
    perform public.void_open_subscription_invoice(subscription_row.id);

    return query select
      'SCHEDULED'::text,
      subscription_row.status,
      null::uuid,
      null::integer,
      subscription_row.current_period_end;

    return;
  end if;

  -- -------------------------------------------------------------------------
  -- A suspended workspace settles up before it changes plan
  -- -------------------------------------------------------------------------
  -- Applying a change grants a fresh period, so allowing it here would let a
  -- workspace suspended for non-payment reactivate itself for free simply by
  -- moving plan. Moving *down* is still allowed - falling back to the free plan
  -- is a legitimate escape, and it grants no paid time.
  if subscription_row.status = 'SUSPENDED' and target_sort >= current_sort then
    raise exception 'This workspace has an unpaid invoice. Settle it before changing plan.'
      using errcode = '22023';
  end if;

  -- -------------------------------------------------------------------------
  -- A payment in flight blocks the change
  -- -------------------------------------------------------------------------
  -- The open invoice is about to be replaced. Voiding it under a shopper who is
  -- on the gateway right now would take their money and refuse the callback, so
  -- the change waits a few minutes instead.
  if exists (
    select 1
    from public.platform_payment_attempts a
    join public.subscription_invoices i on i.id = a.invoice_id
    where i.subscription_id = subscription_row.id
      and i.status = 'OPEN'
      and a.status in ('CREATED', 'PENDING')
  ) then
    raise exception 'A payment for this workspace is in progress. Try again in a few minutes.'
      using errcode = '22023';
  end if;

  -- How long one paid period is for the interval being bought.
  period_length := case
    when target_interval = 'YEARLY' then make_interval(years => 1)
    else make_interval(months => 1)
  end;

  starting_trial := not public.workspace_plan_is_paid(target_workspace_id);

  if starting_trial then
    new_status := 'TRIALING';
    period_start := now();
    -- 14 days whatever the interval. The trial is a taste of the plan, not a
    -- discount on a year: computing it from the interval is what made a yearly
    -- trial last a year.
    period_end := now() + make_interval(days => public.subscription_trial_days());
    -- The invoice covers the first period *after* the trial, because paying it
    -- must buy a period and `mark_invoice_paid` sets the period end from it.
    invoice_start := period_end;
    invoice_end := period_end + period_length;
  elsif subscription_row.status = 'TRIALING' then
    -- Already trialling: the trial carries on, on the better plan. There is
    -- nothing paid to credit and there is no second trial.
    new_status := 'TRIALING';
    period_start := subscription_row.current_period_start;
    period_end := subscription_row.current_period_end;
    invoice_start := period_end;
    invoice_end := period_end + period_length;
  else
    -- A period already paid for: the unused days move to the end of the new one.
    new_status := 'ACTIVE';
    credit_days := greatest(
      ceil(extract(epoch from (subscription_row.current_period_end - now())) / 86400),
      0
    )::integer;
    period_start := now();
    period_end := now() + period_length + make_interval(days => credit_days);
    invoice_start := period_start;
    invoice_end := period_end;
  end if;

  -- The subscription moves first, so the invoice that follows is priced from the
  -- plan it is moving onto.
  update public.subscriptions s
  set plan_version_id = target_version_id,
      billing_interval = target_interval,
      status = new_status,
      current_period_start = period_start,
      current_period_end = period_end,
      scheduled_plan_version_id = null,
      scheduled_change_at = null,
      scheduled_interval = null
  where s.id = subscription_row.id;

  -- Covered by the update trigger, but called explicitly so an interval-only
  -- change still re-derives the usage snapshot.
  perform public.refresh_workspace_limits(target_workspace_id);

  -- The price the invoice has to carry, from the plan just moved onto.
  new_invoice_id := public.set_subscription_invoice(
    subscription_row.id,
    target_version_id,
    target_interval,
    invoice_start,
    invoice_end
  );

  select i.total_minor into price_minor
  from public.subscription_invoices i
  where i.id = new_invoice_id;

  return query select
    'APPLIED'::text,
    new_status,
    new_invoice_id,
    price_minor,
    period_end;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Applying a scheduled downgrade
-- ---------------------------------------------------------------------------

/**
 * Moves subscriptions whose scheduled change has come due.
 *
 * Run from the maintenance sweep, and deliberately before renewals are
 * invoiced: a renewal priced against the plan a merchant has just left would
 * bill them for something they are no longer on.
 */
create or replace function public.apply_scheduled_plan_changes()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  applied integer := 0;
  due record;
  paid boolean;
begin
  for due in
    select s.id, s.workspace_id, s.status, s.scheduled_plan_version_id, s.scheduled_interval
    from public.subscriptions s
    where s.scheduled_plan_version_id is not null
      and s.scheduled_change_at <= now()
    order by s.scheduled_change_at
    for update skip locked
  loop
    paid := exists (
      select 1
      from public.plan_price(due.scheduled_plan_version_id, coalesce(due.scheduled_interval, 'MONTHLY'))
      where amount_minor > 0
    );

    update public.subscriptions s
    set plan_version_id = due.scheduled_plan_version_id,
        billing_interval = coalesce(due.scheduled_interval, s.billing_interval),
        -- A move to a free plan is not a lapse: it is ACTIVE and, because
        -- `workspace_plan_is_paid` is false for it, its period never expires.
        --
        -- A move to a *paid* plan while already suspended stays suspended. The
        -- new period would otherwise be granted without payment, which turns
        -- "downgrade, wait for the sweep" into a way to keep a paid plan alive
        -- for nothing.
        status = case
          when not paid then 'ACTIVE'::public.subscription_status
          when due.status = 'SUSPENDED' then 'SUSPENDED'::public.subscription_status
          else 'ACTIVE'::public.subscription_status
        end,
        current_period_start = now(),
        current_period_end = now()
          + case
              when coalesce(due.scheduled_interval, s.billing_interval) = 'YEARLY'
                then make_interval(years => 1)
              else make_interval(months => 1)
            end,
        scheduled_plan_version_id = null,
        scheduled_change_at = null,
        scheduled_interval = null
    where s.id = due.id;

    perform public.refresh_workspace_limits(due.workspace_id);

    -- A move onto a paid plan needs the invoice to match it; a move to free
    -- leaves nothing to pay, so the open invoice for the period is cancelled
    -- rather than left for a merchant to pay by mistake.
    if paid then
      perform public.set_subscription_invoice(
        due.id,
        due.scheduled_plan_version_id,
        coalesce(due.scheduled_interval, 'MONTHLY'),
        (select s.current_period_start from public.subscriptions s where s.id = due.id),
        (select s.current_period_end from public.subscriptions s where s.id = due.id)
      );
    else
      perform public.void_open_subscription_invoice(due.id);
    end if;

    applied := applied + 1;
  end loop;

  return applied;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Creating a workspace on a chosen plan
-- ---------------------------------------------------------------------------

-- The old two-argument signature is dropped rather than overloaded: with both
-- present, a call naming only the two original arguments would be ambiguous and
-- PostgREST would refuse it.
drop function if exists public.create_workspace(text, text);

/**
 * Creates a workspace, optionally on a paid plan.
 *
 * Provisioning still runs on FREE - that is the path that creates the usage
 * period, the counters and the tenant registry row - and the chosen plan is then
 * applied through `change_workspace_plan`, so a workspace created on Standard is
 * in exactly the state it would be in had the merchant upgraded a minute later.
 * The defaults keep every existing caller working unchanged.
 */
create or replace function public.create_workspace(
  workspace_name text,
  workspace_slug text,
  target_plan_key text default 'FREE',
  target_interval public.plan_interval default 'MONTHLY'
)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  normalized_slug text := lower(trim(workspace_slug));
  created public.workspaces;
  owned integer;
  limit_count integer;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  limit_count := public.user_workspace_limit(current_user_id);

  if limit_count is not null then
    select count(*) into owned
    from public.workspaces w
    where w.created_by = current_user_id;

    if owned >= limit_count then
      raise exception 'Your plan allows % workspace%. Upgrade to add more.',
        limit_count,
        case when limit_count = 1 then '' else 's' end
        using errcode = '22023';
    end if;
  end if;

  insert into public.workspaces (name, slug, created_by)
  values (trim(workspace_name), normalized_slug, current_user_id)
  returning * into created;

  insert into public.workspace_memberships (workspace_id, user_id, role, status)
  values (created.id, current_user_id, 'OWNER', 'ACTIVE');

  perform public.initialize_workspace_entitlements(created.id, 'FREE');

  -- A chosen paid plan becomes a trial with its first invoice; FREE is a no-op.
  if upper(btrim(coalesce(target_plan_key, 'FREE'))) <> 'FREE' then
    perform public.change_workspace_plan(created.id, target_plan_key, target_interval);
  end if;

  return created;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Privileges
-- ---------------------------------------------------------------------------

revoke execute on function public.plan_price(uuid, public.plan_interval)
  from public, anon, authenticated;
grant execute on function public.plan_price(uuid, public.plan_interval)
  to service_role;

-- Internal helpers: reached only from the functions below, which run as their
-- definer, so no client role needs these directly.
revoke execute on function public.set_subscription_invoice(uuid, uuid, public.plan_interval, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.set_subscription_invoice(uuid, uuid, public.plan_interval, timestamptz, timestamptz)
  to service_role;

revoke execute on function public.void_open_subscription_invoice(uuid)
  from public, anon, authenticated;
grant execute on function public.void_open_subscription_invoice(uuid) to service_role;

revoke execute on function public.published_plan_version(text)
  from public, anon, authenticated;
grant execute on function public.published_plan_version(text) to service_role;

-- Merchant-facing: the membership check is inside.
revoke execute on function public.change_workspace_plan(uuid, text, public.plan_interval)
  from public, anon;
grant execute on function public.change_workspace_plan(uuid, text, public.plan_interval)
  to authenticated, service_role;

revoke execute on function public.apply_scheduled_plan_changes()
  from public, anon, authenticated;
grant execute on function public.apply_scheduled_plan_changes() to service_role;

revoke execute on function public.create_workspace(text, text, text, public.plan_interval)
  from public, anon;
grant execute on function public.create_workspace(text, text, text, public.plan_interval)
  to authenticated, service_role;
