-- Meta conversion tracking was available on every plan, including Free.
--
-- The catalogue seeds `integrations.meta_conversion` as false for FREE and true
-- for STANDARD and PREMIUM, and the plan overview lists it as not included - but
-- neither function that matters checked it. A Free workspace could configure a
-- Pixel and a Conversions API token and emit real conversions, so the matrix the
-- merchant was shown was not the one being enforced.
--
-- (Open decision 37.13 - which plans include this, and whether a monthly
-- server-side event limit applies - is still open, and this does not decide it.
-- It enforces the decision the catalogue already carries, so the matrix and the
-- behaviour agree. Changing the decision is an operator edit to the plan.)
--
-- The gate is applied on both sides: writing the integration, and resolving what
-- the storefront should load. A store that loses the entitlement therefore stops
-- emitting too, rather than keeping tracking it no longer pays for.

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

  if not public.can_use_feature(target_workspace_id, 'integrations.meta_conversion') then
    raise exception 'Meta conversion tracking is not included in this plan'
      using errcode = '42501';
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

/**
 * The storefront's slice of the integration, gated on the plan.
 *
 * The entitlement is checked here as well as on write: a store that has
 * downgraded out of the feature stops loading the Pixel rather than keeping it.
 */
create or replace function public.resolve_storefront_conversion(request_hostname text)
returns table (
  pixel_id text,
  consent_mode public.analytics_consent_mode
)
language sql
security definer
set search_path = ''
stable
as $$
  select i.pixel_id, coalesce(ss.analytics_consent_mode, 'OPTIONAL')
  from public.resolve_storefront(request_hostname) r
  join public.store_conversion_integrations i
    on i.store_id = r.store_id
   and i.provider = 'META'
   and i.enabled
   and i.pixel_id is not null
  left join public.store_settings ss on ss.store_id = r.store_id
  where public.can_use_feature(r.workspace_id, 'integrations.meta_conversion');
$$;
