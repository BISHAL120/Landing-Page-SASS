-- The rules for per-store conversion tracking (requirement 18.4).
--
-- The app never writes these tables directly. Every write goes through a
-- function here so the authorization, the consent gate and the idempotency are
-- in one place rather than reconstructed by each caller.

-- ---------------------------------------------------------------------------
-- 1. Consent
-- ---------------------------------------------------------------------------

/**
 * Whether an advertising conversion may be dispatched for this consent state.
 *
 * The store's own mode decides, exactly as the analytics collector does it
 * (open decision 37.14 governs the eventual default, and the switch ships with
 * the storefront consent banner). At OPTIONAL the event is sent and the consent
 * state stored with it; at REQUIRED nothing is dispatched without an explicit
 * advertising or marketing grant.
 */
create or replace function public.conversion_consent_allows(
  p_consent jsonb,
  p_mode public.analytics_consent_mode
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_mode = 'OPTIONAL' then true
    when coalesce(p_consent ->> 'advertising', 'false') = 'true' then true
    when coalesce(p_consent ->> 'marketing', 'false') = 'true' then true
    else false
  end;
$$;

revoke execute on function public.conversion_consent_allows(jsonb, public.analytics_consent_mode)
  from public, anon, authenticated;
grant execute on function public.conversion_consent_allows(jsonb, public.analytics_consent_mode)
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. The integration
-- ---------------------------------------------------------------------------

/**
 * Creates or updates a store's conversion integration.
 *
 * The token is write-only. A caller that does not pass one leaves whatever is
 * stored untouched, so saving an unrelated field (the pixel id, the test code,
 * the enabled flag) cannot blank the credential. Replacing or clearing it
 * invalidates the last verification, because that result no longer describes
 * what is configured.
 *
 * Authorization is ADMIN membership of the store's workspace, checked here
 * rather than in the page that calls it.
 */
create or replace function public.save_store_conversion_integration(
  target_store_id uuid,
  p_pixel_id text,
  p_test_event_code text,
  p_enabled boolean,
  p_replace_token boolean default false,
  p_token_ciphertext text default null,
  p_token_hint text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace_id uuid;
begin
  select s.workspace_id into target_workspace_id
  from public.stores s
  where s.id = target_store_id;

  if target_workspace_id is null then
    raise exception 'Unknown store' using errcode = '22023';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not allowed to configure this store' using errcode = '42501';
  end if;

  -- A blank string is an empty field, not a value. Normalised so the upsert
  -- below cannot store one and the format check sees a real absence.
  p_pixel_id := nullif(btrim(coalesce(p_pixel_id, '')), '');
  p_test_event_code := nullif(btrim(coalesce(p_test_event_code, '')), '');

  if p_enabled and p_pixel_id is null then
    raise exception 'A Pixel id is required before tracking can be enabled'
      using errcode = '22023';
  end if;

  insert into public.store_conversion_integrations (
    workspace_id, store_id, provider, enabled, pixel_id,
    token_ciphertext, token_hint, test_event_code
  )
  values (
    target_workspace_id, target_store_id, 'META', p_enabled, p_pixel_id,
    case when p_replace_token then p_token_ciphertext end,
    case when p_replace_token then p_token_hint end,
    p_test_event_code
  )
  on conflict (store_id, provider) do update set
    enabled = excluded.enabled,
    pixel_id = excluded.pixel_id,
    test_event_code = excluded.test_event_code,
    token_ciphertext = case
      when p_replace_token then excluded.token_ciphertext
      else public.store_conversion_integrations.token_ciphertext
    end,
    token_hint = case
      when p_replace_token then excluded.token_hint
      else public.store_conversion_integrations.token_hint
    end,
    -- A replaced credential invalidates a verification of the old one. A plain
    -- enable/disable keeps it: the credential did not change.
    last_verified_at = case
      when p_replace_token then null
      else public.store_conversion_integrations.last_verified_at
    end,
    last_verification_status = case
      when p_replace_token then null
      else public.store_conversion_integrations.last_verification_status
    end,
    last_verification_error = case
      when p_replace_token then null
      else public.store_conversion_integrations.last_verification_error
    end;
end;
$$;

/** Removes the integration entirely, discarding the stored token. */
create or replace function public.remove_store_conversion_integration(
  target_store_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace_id uuid;
begin
  select s.workspace_id into target_workspace_id
  from public.stores s
  where s.id = target_store_id;

  if target_workspace_id is null then
    raise exception 'Unknown store' using errcode = '22023';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not allowed to configure this store' using errcode = '42501';
  end if;

  delete from public.store_conversion_integrations
  where store_id = target_store_id and provider = 'META';
end;
$$;

/** Records the outcome of a verification the app performed against Meta. */
create or replace function public.mark_store_conversion_integration_verified(
  target_store_id uuid,
  p_ok boolean,
  p_error text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace_id uuid;
begin
  select s.workspace_id into target_workspace_id
  from public.stores s
  where s.id = target_store_id;

  if target_workspace_id is null then
    raise exception 'Unknown store' using errcode = '22023';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not allowed to configure this store' using errcode = '42501';
  end if;

  update public.store_conversion_integrations
  set last_verified_at = now(),
      last_verification_status = case when p_ok then 'OK' else 'FAILED' end,
      last_verification_error = case when p_ok then null else left(coalesce(p_error, 'Verification failed'), 500) end
  where store_id = target_store_id and provider = 'META';
end;
$$;

/**
 * The decrypted-at-rest credential, for the delivery worker only.
 *
 * Returns ciphertext; the master key that decrypts it is an application secret
 * and is never in the database. The token is readable only here, and this
 * function is granted to no client role.
 */
create or replace function public.conversion_integration_secret(target_store_id uuid)
returns table (
  pixel_id text,
  token_ciphertext text,
  test_event_code text
)
language sql
security definer
set search_path = ''
stable
as $$
  select i.pixel_id, i.token_ciphertext, i.test_event_code
  from public.store_conversion_integrations i
  where i.store_id = target_store_id
    and i.provider = 'META'
    and i.enabled;
$$;

-- ---------------------------------------------------------------------------
-- 3. Recording a conversion
-- ---------------------------------------------------------------------------

/**
 * Records a server-side conversion and queues its delivery.
 *
 * Idempotent on (store_id, event_id): the same conversion recorded twice - a
 * retried trigger, a replayed webhook - yields one event and one delivery. The
 * delivery is created only when the store has tracking enabled and the consent
 * state permits advertising, but the event itself is always recorded, because
 * it is the platform's own record that the conversion happened.
 */
create or replace function public.record_conversion_event(
  target_store_id uuid,
  p_name public.conversion_event_name,
  p_source public.conversion_event_source,
  p_event_id text,
  p_occurred_at timestamptz,
  p_event_source_url text default null,
  p_value_minor integer default null,
  p_currency text default null,
  p_order_id uuid default null,
  p_consent jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace_id uuid;
  integration record;
  consent_mode public.analytics_consent_mode;
  resolved_event_id uuid;
  inserted boolean := false;
begin
  select s.workspace_id,
         coalesce(ss.analytics_consent_mode, 'OPTIONAL')
  into target_workspace_id, consent_mode
  from public.stores s
  left join public.store_settings ss on ss.store_id = s.id
  where s.id = target_store_id;

  if target_workspace_id is null then
    raise exception 'Unknown store' using errcode = '22023';
  end if;

  if length(coalesce(p_event_id, '')) < 8 then
    raise exception 'A conversion needs a stable event id' using errcode = '22023';
  end if;

  insert into public.conversion_events (
    workspace_id, store_id, name, source, event_id,
    occurred_at, event_source_url, value_minor, currency, order_id, consent
  )
  values (
    target_workspace_id, target_store_id, p_name, p_source, p_event_id,
    coalesce(p_occurred_at, now()), p_event_source_url, p_value_minor,
    p_currency, p_order_id, coalesce(p_consent, '{}'::jsonb)
  )
  on conflict (store_id, event_id) do nothing
  returning id into resolved_event_id;

  inserted := resolved_event_id is not null;

  if not inserted then
    select e.id into resolved_event_id
    from public.conversion_events e
    where e.store_id = target_store_id and e.event_id = p_event_id;

    -- The conversion is already recorded, so its delivery already exists (or
    -- was deliberately withheld). Nothing more to do.
    return resolved_event_id;
  end if;

  select i.enabled, i.pixel_id into integration
  from public.store_conversion_integrations i
  where i.store_id = target_store_id and i.provider = 'META';

  if coalesce(integration.enabled, false)
     and integration.pixel_id is not null
     and public.conversion_consent_allows(coalesce(p_consent, '{}'::jsonb), consent_mode)
  then
    insert into public.conversion_deliveries (
      conversion_event_id, workspace_id, store_id, provider
    )
    values (resolved_event_id, target_workspace_id, target_store_id, 'META')
    on conflict (conversion_event_id, provider) do nothing;
  end if;

  return resolved_event_id;
end;
$$;

/**
 * Emits a Purchase conversion when an order becomes paid.
 *
 * A trigger rather than a call in the application, so the conversion is recorded
 * in the same transaction that recorded the payment: a queue outage, a crashed
 * consumer or a redeploy cannot lose it. Delivery is still deferred - this only
 * writes the intent.
 *
 * The event id is shared with the browser pixel on the thank-you page, which is
 * what makes Meta collapse the two copies into one conversion.
 */
create or replace function public.enqueue_purchase_conversion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.record_conversion_event(
    new.store_id,
    'PURCHASE',
    'SERVER',
    'purchase:' || new.public_id,
    coalesce(new.paid_at, now()),
    null,
    new.total_minor,
    new.currency,
    new.id,
    new.consent
  );

  return new;
end;
$$;

create trigger orders_enqueue_purchase_conversion
  after update on public.orders
  for each row
  when (old.paid_at is null and new.paid_at is not null)
  execute function public.enqueue_purchase_conversion();

-- ---------------------------------------------------------------------------
-- 4. The delivery queue
-- ---------------------------------------------------------------------------

/**
 * Claims a batch of due deliveries.
 *
 * Takes a lease by pushing `next_attempt_at` forward, so a consumer that dies
 * mid-delivery returns its rows rather than losing them. `attempts` is
 * incremented on claim: an attempt that produced no outcome still consumed a
 * try, and the ceiling counts tries, not recorded failures.
 */
create or replace function public.claim_conversion_deliveries(p_limit integer default 20)
returns table (
  delivery_id uuid,
  conversion_event_id uuid,
  workspace_id uuid,
  store_id uuid,
  provider public.conversion_provider,
  attempts integer,
  name public.conversion_event_name,
  event_id text,
  occurred_at timestamptz,
  event_source_url text,
  value_minor integer,
  currency text,
  order_id uuid
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select d.id
    from public.conversion_deliveries d
    where d.status = 'PENDING'
      and d.next_attempt_at <= now()
    order by d.next_attempt_at
    limit least(greatest(coalesce(p_limit, 20), 1), 100)
    for update skip locked
  ),
  claimed as (
    update public.conversion_deliveries d
    set attempts = d.attempts + 1,
        next_attempt_at = now() + interval '5 minutes'
    from due
    where d.id = due.id
    returning d.id, d.conversion_event_id, d.store_id, d.workspace_id, d.provider, d.attempts
  )
  select c.id, e.id, c.workspace_id, c.store_id, c.provider, c.attempts,
         e.name, e.event_id, e.occurred_at, e.event_source_url,
         e.value_minor, e.currency, e.order_id
  from claimed c
  join public.conversion_events e on e.id = c.conversion_event_id;
end;
$$;

/** The attempt ceiling before a delivery is dead-lettered for an operator. */
create or replace function public.conversion_delivery_max_attempts()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 5;
$$;

/**
 * Records the outcome of one delivery attempt.
 *
 * A retryable failure goes back to PENDING with a bounded exponential backoff;
 * only the ceiling moves it to FAILED, which is the dead-letter state an
 * operator retries. A success clears the error and stamps the time.
 */
create or replace function public.settle_conversion_delivery(
  p_delivery_id uuid,
  p_delivered boolean,
  p_error text default null,
  p_response jsonb default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_delivered then
    update public.conversion_deliveries
    set status = 'DELIVERED',
        delivered_at = now(),
        last_error = null,
        provider_response = p_response
    where id = p_delivery_id;

    return;
  end if;

  update public.conversion_deliveries
  set last_error = left(coalesce(p_error, 'Delivery failed'), 500),
      provider_response = coalesce(p_response, provider_response),
      status = case
        when attempts >= public.conversion_delivery_max_attempts()
          then 'FAILED'::public.conversion_delivery_status
        else 'PENDING'::public.conversion_delivery_status
      end,
      -- 30s, 60s, 120s, 240s, capped at an hour. Bounded so a long provider
      -- outage does not push the next attempt days out.
      next_attempt_at = case
        when attempts >= public.conversion_delivery_max_attempts() then next_attempt_at
        else now() + make_interval(
          secs => least(30 * power(2, greatest(attempts - 1, 0))::integer, 3600)
        )
      end
  where id = p_delivery_id;
end;
$$;

/** An operator's retry: a dead-lettered delivery goes back with a full budget. */
create or replace function public.requeue_conversion_delivery(
  p_delivery_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  affected integer;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A retry needs a reason' using errcode = '22023';
  end if;

  update public.conversion_deliveries
  set status = 'PENDING',
      attempts = 0,
      next_attempt_at = now(),
      last_error = null
  where id = p_delivery_id
    and status = 'FAILED';

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'Only a failed delivery can be retried' using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'conversion.requeued',
    'conversion_delivery',
    p_delivery_id::text,
    jsonb_build_object('reason', trim(p_reason))
  );
end;
$$;

/**
 * Deletes recorded conversions past the retention window.
 *
 * Only events with no delivery still waiting are removed: a PENDING delivery is
 * work not yet done, and deleting its event would silently drop a conversion
 * that was owed. Deliveries cascade with their event.
 */
create or replace function public.prune_conversions(p_days integer default 90)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  delete from public.conversion_events e
  where e.received_at < now() - make_interval(days => greatest(coalesce(p_days, 90), 1))
    and not exists (
      select 1
      from public.conversion_deliveries d
      where d.conversion_event_id = e.id
        and d.status = 'PENDING'
    );

  get diagnostics removed = row_count;

  return removed;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Privileges
-- ---------------------------------------------------------------------------

-- Merchant-facing. Membership is checked inside each function.
revoke execute on function public.save_store_conversion_integration(uuid, text, text, boolean, boolean, text, text)
  from public, anon;
grant execute on function public.save_store_conversion_integration(uuid, text, text, boolean, boolean, text, text)
  to authenticated, service_role;

revoke execute on function public.remove_store_conversion_integration(uuid)
  from public, anon;
grant execute on function public.remove_store_conversion_integration(uuid)
  to authenticated, service_role;

revoke execute on function public.mark_store_conversion_integration_verified(uuid, boolean, text)
  from public, anon;
grant execute on function public.mark_store_conversion_integration_verified(uuid, boolean, text)
  to authenticated, service_role;

-- Operator-facing. is_platform_admin is checked inside.
revoke execute on function public.requeue_conversion_delivery(uuid, text)
  from public, anon;
grant execute on function public.requeue_conversion_delivery(uuid, text)
  to authenticated, service_role;

-- Server-only. These read the credential or drive the queue, so no client role
-- may call them.
revoke execute on function public.conversion_integration_secret(uuid)
  from public, anon, authenticated;
grant execute on function public.conversion_integration_secret(uuid) to service_role;

revoke execute on function public.record_conversion_event(uuid, public.conversion_event_name, public.conversion_event_source, text, timestamptz, text, integer, text, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_conversion_event(uuid, public.conversion_event_name, public.conversion_event_source, text, timestamptz, text, integer, text, uuid, jsonb)
  to service_role;

revoke execute on function public.claim_conversion_deliveries(integer)
  from public, anon, authenticated;
grant execute on function public.claim_conversion_deliveries(integer) to service_role;

revoke execute on function public.settle_conversion_delivery(uuid, boolean, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.settle_conversion_delivery(uuid, boolean, text, jsonb)
  to service_role;

revoke execute on function public.enqueue_purchase_conversion()
  from public, anon, authenticated;
grant execute on function public.enqueue_purchase_conversion() to service_role;

revoke execute on function public.prune_conversions(integer)
  from public, anon, authenticated;
grant execute on function public.prune_conversions(integer) to service_role;
