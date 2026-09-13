-- "Unlimited" has one spelling, and these functions must all agree on it.
--
-- `plan_entitlements.value` and `entitlement_grants.value` are `jsonb not null`,
-- and the schema documents JSON null (`'null'::jsonb`) as "unlimited" - the
-- seeded PREMIUM plan uses it for `orders.monthly` and `sections.plan_included`.
-- `initialize_workspace_entitlements` and `merchant_order_limit` already treat
-- JSON null as no ceiling, but two readers - and the plan writer - still tested
-- for *SQL* NULL, which a `not null` column can never hold. The result was that
-- an unlimited entitlement read as "not usable" (`can_use_feature`),
-- raised P0006 (`get_limit`), or made the writer fail outright (`admin_save_plan`
-- turned JSON null into SQL NULL and hit the not-null constraint).
--
-- This is a corrected replacement, not an edit of a shipped migration.

-- ---------------------------------------------------------------------------
-- Readers
-- ---------------------------------------------------------------------------

create or replace function public.can_use_feature(
  target_workspace_id uuid,
  target_feature_key text
)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select case
    when e.granted is not true then false
    -- A JSON null is "unlimited", which is always available.
    when e.value is null or jsonb_typeof(e.value) = 'null' then true
    when jsonb_typeof(e.value) = 'boolean' then (e.value)::boolean
    when jsonb_typeof(e.value) = 'number' then (e.value)::numeric > 0
    else false
  end
  from public.get_entitlement(target_workspace_id, target_feature_key) e;
$$;

create or replace function public.get_limit(
  target_workspace_id uuid,
  target_resource_key text
)
returns integer
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  entitlement record;
begin
  select * into entitlement
  from public.get_entitlement(target_workspace_id, target_resource_key);

  if entitlement.granted is not true then
    raise exception 'Feature % is not granted to this workspace', target_resource_key
      using errcode = 'P0005';
  end if;

  -- Nil (no ceiling). SQL NULL for the absent-row case, JSON null for the
  -- stored "unlimited" value; both mean the same thing here.
  if entitlement.value is null or jsonb_typeof(entitlement.value) = 'null' then
    return null;
  end if;

  if jsonb_typeof(entitlement.value) <> 'number' then
    raise exception 'Feature % is not a numeric limit', target_resource_key
      using errcode = 'P0006';
  end if;

  return (entitlement.value)::integer;
end;
$$;

-- ---------------------------------------------------------------------------
-- The plan writer
-- ---------------------------------------------------------------------------
-- Same function as 20260918000003, with one branch corrected: a JSON null
-- entitlement is stored as JSON null rather than converted to SQL NULL. The
-- column is `jsonb not null`, so the old conversion raised 23502 and an operator
-- could not save any plan that contained an unlimited entitlement - including a
-- re-save of the seeded PREMIUM plan.

create or replace function public.admin_save_plan(
  p_plan_id uuid,
  p_name text,
  p_description text,
  p_sort_order integer,
  p_prices jsonb,
  p_entitlements jsonb,
  p_apply_to_subscribers boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_version integer;
  new_version_id uuid;
  previous_version_id uuid;
  price jsonb;
  price_amount integer;
  entitlement record;
  affected integer := 0;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_name is null or length(trim(p_name)) = 0 then
    raise exception 'A plan needs a name' using errcode = '22023';
  end if;

  if not exists (select 1 from public.plans p where p.id = p_plan_id) then
    raise exception 'Unknown plan' using errcode = '22023';
  end if;

  if p_prices is null or jsonb_typeof(p_prices) <> 'array' or jsonb_array_length(p_prices) = 0 then
    raise exception 'A plan needs at least one price' using errcode = '22023';
  end if;

  if p_entitlements is null or jsonb_typeof(p_entitlements) <> 'object' then
    raise exception 'Entitlements must be an object' using errcode = '22023';
  end if;

  -- The plan's own row: name and description are not versioned, because they are
  -- what the plan *is* rather than what it promises.
  update public.plans
  set name = trim(p_name),
      description = nullif(trim(coalesce(p_description, '')), ''),
      sort_order = coalesce(p_sort_order, sort_order)
  where id = p_plan_id;

  select pv.id into previous_version_id
  from public.plan_versions pv
  where pv.plan_id = p_plan_id
  order by pv.version desc
  limit 1;

  select coalesce(max(pv.version), 0) + 1 into next_version
  from public.plan_versions pv
  where pv.plan_id = p_plan_id;

  insert into public.plan_versions (plan_id, version, lifecycle, effective_from)
  values (p_plan_id, next_version, 'PUBLISHED', now())
  returning id into new_version_id;

  -- The version it replaces keeps its lifecycle and gains an end date. It is
  -- never retired: `plan_versions_select_published` filters reads to PUBLISHED,
  -- so retiring one would make the dashboard's plan lookup return null for every
  -- workspace still pointing at it - their plan badge would simply disappear.
  if previous_version_id is not null then
    update public.plan_versions
    set effective_to = now()
    where id = previous_version_id
      and effective_to is null;
  end if;

  for price in select * from jsonb_array_elements(p_prices)
  loop
    price_amount := coalesce(
      price ->> 'amountMinor', price ->> 'amount_minor'
    )::integer;

    if price_amount is null or price_amount < 0 then
      raise exception 'A price cannot be negative' using errcode = '22023';
    end if;

    insert into public.plan_prices (
      plan_version_id, currency, interval, amount_minor, active
    )
    values (
      new_version_id,
      upper(coalesce(price ->> 'currency', 'USD')),
      (coalesce(price ->> 'interval', 'MONTHLY'))::public.plan_interval,
      price_amount,
      true
    );
  end loop;

  for entitlement in
    select key, value from jsonb_each(p_entitlements)
  loop
    insert into public.plan_entitlements (plan_version_id, feature_key, value)
    values (
      new_version_id,
      entitlement.key,
      -- Stored verbatim. A JSON null IS the "unlimited" value in this schema and
      -- the column is `jsonb not null`, so converting it to SQL NULL would be a
      -- 23502 for the caller rather than a value the readers can resolve.
      entitlement.value
    );
  end loop;

  if coalesce(p_apply_to_subscribers, true) then
    update public.subscriptions s
    set plan_version_id = new_version_id
    where s.plan_version_id in (
      select pv.id from public.plan_versions pv where pv.plan_id = p_plan_id
    );

    get diagnostics affected = row_count;
  end if;

  insert into public.platform_audit_log (
    actor_id, actor_email, action, target_type, target_id, details
  )
  values (
    (select auth.uid()),
    (select p.email from public.profiles p where p.id = (select auth.uid())),
    'plan.saved',
    'plan',
    p_plan_id::text,
    jsonb_build_object(
      'name', trim(p_name),
      'version', next_version,
      'prices', p_prices,
      'entitlements', p_entitlements,
      'subscribersMoved', affected
    )
  );

  return new_version_id;
end;
$$;
