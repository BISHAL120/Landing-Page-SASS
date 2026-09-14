-- A downgrade could void an invoice a shopper was paying right then.
--
-- `change_workspace_plan` voided the open invoice in its downgrade branch, and
-- only checked for a payment in flight afterwards. Pay in one tab and downgrade
-- in another and the sequence is: the shopper is redirected to the gateway, the
-- invoice is voided underneath them, the provider takes the money, and
-- `mark_invoice_paid` refuses the callback because the invoice is void. The
-- merchant is charged, no period is granted, and nothing reconciles it.
--
-- The in-flight check moves above the downgrade branch, so the change waits a
-- few minutes instead. It is placed after the "nothing to do" branch, which
-- returns before any invoice could be touched - a no-op should not be refused
-- because somebody happens to be paying.
--
-- This is a corrected replacement, not an edit of a shipped migration.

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
  -- A payment in flight blocks the change
  -- -------------------------------------------------------------------------
  -- Checked before anything is written, and in particular before the downgrade
  -- branch voids the open invoice. Voiding one under a shopper who is on the
  -- gateway right now would take their money and refuse the callback, so the
  -- change waits a few minutes instead. It sits after the no-op branch, because
  -- a change that writes nothing should not be refused.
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
