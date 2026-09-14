-- Collecting a subscription payment online.
--
-- `platform_payment_attempts` and `platform_payment_events` were created with the
-- billing tables for exactly this and have only ever been written by the manual
-- path, because online collection was deferred (open decisions 37.6/37.7). This
-- is the other half: the same shape as the store checkout's attempt lifecycle,
-- against the platform ledger, ending at `mark_invoice_paid` — which remains the
-- single function that can say an invoice is paid.
--
-- The split follows requirement 16.2: separate ledgers, separate route, separate
-- callback. Nothing here reads or writes `payment_attempts`, so a store order and
-- a subscription invoice cannot be confused for one another even by a reference
-- collision.

-- ---------------------------------------------------------------------------
-- 1. Starting a payment
-- ---------------------------------------------------------------------------

/**
 * Opens an attempt to collect an invoice.
 *
 * Granted to `authenticated` because the caller is the merchant's own browser
 * session, and the membership check is the authorization — the same shape as
 * `change_workspace_plan`. Nothing about the amount is accepted from the caller:
 * it is copied from the invoice.
 */
create or replace function public.create_platform_payment_attempt(
  target_invoice_id uuid,
  target_provider_key text,
  p_idempotency_key text,
  target_return_url text,
  target_cancel_url text
)
returns public.platform_payment_attempts
language plpgsql
security definer
set search_path = ''
as $$
declare
  invoice_row public.subscription_invoices;
  created public.platform_payment_attempts;
begin
  select * into invoice_row
  from public.subscription_invoices i
  where i.id = target_invoice_id;

  if invoice_row.id is null then
    raise exception 'Unknown invoice' using errcode = '22023';
  end if;

  if not public.is_workspace_member(invoice_row.workspace_id, 'ADMIN') then
    raise exception 'Not allowed to pay this invoice' using errcode = '42501';
  end if;

  if invoice_row.status <> 'OPEN' then
    raise exception 'This invoice is not open' using errcode = '22023';
  end if;

  if target_provider_key is null or length(btrim(target_provider_key)) = 0 then
    raise exception 'A payment provider is required' using errcode = '22023';
  end if;

  -- Copied from the invoice, never from the caller. A payment for a different
  -- figure than the invoice would be refused later by `mark_invoice_paid`, but
  -- failing here means no attempt row is created for a payment that can never
  -- succeed.
  insert into public.platform_payment_attempts (
    context,
    workspace_id,
    invoice_id,
    provider_key,
    amount_minor,
    currency,
    idempotency_key,
    return_url,
    cancel_url
  )
  values (
    'PLATFORM_BILLING',
    invoice_row.workspace_id,
    invoice_row.id,
    target_provider_key,
    invoice_row.total_minor,
    invoice_row.currency,
    p_idempotency_key,
    target_return_url,
    target_cancel_url
  )
  on conflict (idempotency_key) do nothing
  returning * into created;

  if created.id is null then
    select * into created
    from public.platform_payment_attempts a
    where a.idempotency_key = p_idempotency_key;
  end if;

  return created;
end;
$$;

/**
 * Records the provider's own reference once it has accepted the payment.
 *
 * Matches `mark_payment_attempt_pending` on the store side: the attempt exists
 * before the provider is called, so a provider that is reached but never returns
 * still leaves evidence.
 */
create or replace function public.mark_platform_payment_attempt_pending(
  target_attempt_id uuid,
  target_provider_reference text,
  target_provider_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempt_row public.platform_payment_attempts;
begin
  select * into attempt_row
  from public.platform_payment_attempts a
  where a.id = target_attempt_id
  for update;

  if attempt_row.id is null then
    raise exception 'Unknown payment attempt' using errcode = '22023';
  end if;

  if not public.is_workspace_member(attempt_row.workspace_id, 'ADMIN') then
    raise exception 'Not allowed to update this payment' using errcode = '42501';
  end if;

  update public.platform_payment_attempts a
  set provider_reference = target_provider_reference,
      provider_metadata = coalesce(target_provider_metadata, '{}'::jsonb),
      status = 'PENDING',
      expires_at = now() + interval '2 hours'
  where a.id = target_attempt_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. The provider's answer
-- ---------------------------------------------------------------------------

/**
 * Applies a verified provider result to an invoice.
 *
 * The platform twin of `apply_payment_result`, and it ends in the same place:
 * `mark_invoice_paid`, which flips the invoice, extends the period, clears a
 * suspension and queues `subscription.paid`.
 *
 * `service_role` only. The only caller is a callback route after it has verified
 * the provider, and nothing in a browser may reach a function that decides money
 * changed hands (requirement 16.4).
 */
create or replace function public.apply_platform_payment_result(
  payment_provider_key text,
  reported_event_id text,
  reported_reference text,
  reported_outcome text,
  reported_amount_minor integer,
  reported_currency text,
  provider_event_type text default null,
  raw_payload jsonb default '{}'::jsonb,
  reported_transaction_id text default null
)
returns table (
  invoice_id uuid,
  applied boolean,
  rejection_reason text,
  subscription_status public.subscription_status
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempt_row public.platform_payment_attempts;
  event_id uuid;
  settled boolean := false;
  reason text;
  invoice_row public.subscription_invoices;
begin
  if reported_outcome not in ('SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED') then
    raise exception 'Unknown payment outcome: %', reported_outcome
      using errcode = '22023';
  end if;

  if reported_event_id is null or length(btrim(reported_event_id)) = 0 then
    raise exception 'A provider event id is required' using errcode = '22023';
  end if;

  -- The attempt is resolved first because the event ledger is per workspace, and
  -- an event for a reference we do not know has no workspace to belong to. It is
  -- reported rather than recorded: an unknown reference is a misconfigured
  -- deployment or a forged callback, and neither is improved by a row.
  select * into attempt_row
  from public.platform_payment_attempts a
  where a.provider_key = payment_provider_key
    and a.provider_reference = reported_reference
  for update;

  if attempt_row.id is null then
    return query select null::uuid, false, 'Unknown payment reference'::text,
      null::public.subscription_status;

    return;
  end if;

  -- The raw-callback ledger, and the dedup. A repeated IPN returns here with no
  -- row, and is answered without applying anything a second time.
  insert into public.platform_payment_events (
    workspace_id, attempt_id, provider_key, provider_event_id, event_type, payload
  )
  values (
    attempt_row.workspace_id,
    attempt_row.id,
    payment_provider_key,
    reported_event_id,
    provider_event_type,
    coalesce(raw_payload, '{}'::jsonb)
  )
  on conflict (provider_key, provider_event_id) do nothing
  returning id into event_id;

  if event_id is null then
    return query select attempt_row.invoice_id, false, 'This event was already applied'::text,
      (select s.status from public.subscriptions s
        join public.subscription_invoices i on i.subscription_id = s.id
        where i.id = attempt_row.invoice_id);

    return;
  end if;

  if attempt_row.status = 'SUCCEEDED' then
    return query select attempt_row.invoice_id, false, 'This payment was already applied'::text,
      (select s.status from public.subscriptions s
        join public.subscription_invoices i on i.subscription_id = s.id
        where i.id = attempt_row.invoice_id);

    return;
  end if;

  -- The figure check. A gateway that collected something other than the invoice
  -- total is not a payment for it, and applying it would give away a period for
  -- the wrong money.
  if reported_outcome = 'SUCCEEDED' then
    if reported_amount_minor is not null
      and reported_amount_minor <> attempt_row.amount_minor
    then
      reason := 'The reported amount does not match the invoice';

      update public.platform_payment_attempts a
      set status = 'FAILED',
          provider_metadata = coalesce(a.provider_metadata, '{}'::jsonb)
            || jsonb_build_object('rejection', reason),
          completed_at = now()
      where a.id = attempt_row.id;

      return query select attempt_row.invoice_id, false, reason,
        (select s.status from public.subscriptions s
          join public.subscription_invoices i on i.subscription_id = s.id
          where i.id = attempt_row.invoice_id);

      return;
    end if;

    if reported_currency is not null
      and upper(btrim(reported_currency)) <> attempt_row.currency
    then
      reason := 'The reported currency does not match the invoice';

      update public.platform_payment_attempts a
      set status = 'FAILED',
          provider_metadata = coalesce(a.provider_metadata, '{}'::jsonb)
            || jsonb_build_object('rejection', reason),
          completed_at = now()
      where a.id = attempt_row.id;

      return query select attempt_row.invoice_id, false, reason,
        (select s.status from public.subscriptions s
          join public.subscription_invoices i on i.subscription_id = s.id
          where i.id = attempt_row.invoice_id);

      return;
    end if;
  end if;

  if reported_outcome = 'SUCCEEDED' then
    update public.platform_payment_attempts a
    set status = 'SUCCEEDED',
        provider_transaction_id = reported_transaction_id,
        completed_at = now()
    where a.id = attempt_row.id;

    -- The one door money goes through.
    perform public.mark_invoice_paid(
      attempt_row.invoice_id,
      attempt_row.amount_minor,
      attempt_row.currency,
      reported_reference,
      'provider:' || payment_provider_key
    );

    settled := true;
  else
    update public.platform_payment_attempts a
    set status = reported_outcome::public.payment_attempt_status,
        provider_transaction_id = coalesce(reported_transaction_id, a.provider_transaction_id),
        completed_at = now()
    where a.id = attempt_row.id
      and a.status <> 'SUCCEEDED';
  end if;

  select * into invoice_row
  from public.subscription_invoices i where i.id = attempt_row.invoice_id;

  update public.platform_payment_events e
  set processed_at = now()
  where e.id = event_id;

  return query select
    attempt_row.invoice_id,
    settled,
    null::text,
    (select s.status from public.subscriptions s where s.id = invoice_row.subscription_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Privileges
-- ---------------------------------------------------------------------------

-- The merchant's own session starts a payment; the membership check inside is the
-- authorization.
revoke execute on function public.create_platform_payment_attempt(uuid, text, text, text, text)
  from public, anon;
grant execute on function public.create_platform_payment_attempt(uuid, text, text, text, text)
  to authenticated, service_role;

revoke execute on function public.mark_platform_payment_attempt_pending(uuid, text, jsonb)
  from public, anon;
grant execute on function public.mark_platform_payment_attempt_pending(uuid, text, jsonb)
  to authenticated, service_role;

-- Provider callbacks only. Nothing in a browser may decide money moved.
revoke execute on function public.apply_platform_payment_result(text, text, text, text, integer, text, text, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.apply_platform_payment_result(text, text, text, text, integer, text, text, jsonb, text)
  to service_role;
