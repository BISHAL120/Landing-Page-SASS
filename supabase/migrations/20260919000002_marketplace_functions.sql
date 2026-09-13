-- Marketplace behaviour: the entitlement gate, installation, and the operator
-- functions that publish and grant catalogue entries.
--
-- Requirement 8.3 names `canInstallSection` as part of the entitlement service,
-- and that is exactly what this migration adds: one implementation of "may this
-- workspace use this variant", used by the editor, by the save path and by the
-- install action, so those three cannot disagree.
--
-- Two rules shape the gate:
--
--   1. **A variant with no catalogue row, or no active price, is FREE.** Every
--      compiled section was usable before the catalogue existed, and a sync that
--      has not run yet must not lock merchants out of what they already had.
--      Publishing a price is how a section becomes premium; its absence is not.
--   2. **Ownership outlives entitlement.** A plan lapse, a downgrade or a
--      variant being promoted to PLAN never takes a page down or un-owns what a
--      workspace already has (requirement 8.4: disable new use, preserve
--      existing data safely). The gate therefore refuses *new* installs and
--      never rewrites existing ones.

-- ---------------------------------------------------------------------------
-- The gate
-- ---------------------------------------------------------------------------

/**
 * May this workspace install each of these registry keys?
 *
 * Batched because the save path asks about several keys at once, and the editor
 * asks about the whole catalogue while rendering. One implementation, two
 * callers.
 *
 * Returns a row per requested key, including keys with no catalogue entry, so a
 * caller never has to distinguish "no answer" from "denied".
 */
create or replace function public.can_install_sections(
  target_workspace_id uuid,
  target_registry_keys text[]
)
returns table (
  registry_key text,
  allowed boolean,
  source text,
  reason text
)
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  input_key text;
  variant_record record;
  owned_source public.library_source;
  price_type public.marketplace_entitlement_type;
  allowance integer;
  consumed integer;
  -- The allowance is a count of owned PLAN sections, so a batch that adds more
  -- than one must account for what the batch itself is about to consume.
  -- Without this every key reads the same `consumed` and they all pass, which
  -- over-grants the plan.
  plan_remaining integer;
  plan_remaining_known boolean := false;
begin
  -- SECURITY DEFINER bypasses RLS, so the tenant check is explicit. The service
  -- role has no auth.uid() and is allowed through, as everywhere else.
  perform public.assert_usage_access(target_workspace_id);

  foreach input_key in array coalesce(target_registry_keys, '{}'::text[])
  loop
    registry_key := input_key;
    allowed := false;
    source := null;
    reason := null;

    select v.id, v.item_id, v.lifecycle, i.lifecycle as item_lifecycle
    into variant_record
    from public.marketplace_variants v
    join public.marketplace_items i on i.id = v.item_id
    where v.registry_key = input_key;

    if not found then
      -- Not catalogued. Available, because it was available yesterday.
      allowed := true;
      source := 'FREE';
      return next;
      continue;
    end if;

    -- A variant is offered only when it and its item are published. The
    -- catalogue read path hides a DRAFT item, so the gate must not allow what
    -- the catalogue never shows.
    if variant_record.lifecycle <> 'PUBLISHED'
       or variant_record.item_lifecycle = 'DRAFT' then
      allowed := false;
      reason := 'NOT_PUBLISHED';
      return next;
      continue;
    end if;

    -- Owned? Any active row for *any variant of the same item* counts, so a
    -- v1 -> v2 release does not silently un-own a paying workspace.
    --
    -- Ordered by the strongest claim so the UI can say why: a workspace that
    -- both bought the item and is on a plan that includes it should be told it
    -- bought it.
    select li.source
    into owned_source
    from public.workspace_library_items li
    join public.marketplace_variants sibling on sibling.id = li.variant_id
    where li.workspace_id = target_workspace_id
      and li.status = 'ACTIVE'
      and sibling.item_id = variant_record.item_id
    order by case li.source
      when 'PURCHASE' then 1
      when 'GRANT' then 2
      when 'PLAN' then 3
      else 4
    end
    limit 1;

    if owned_source is not null then
      allowed := true;
      source := owned_source::text;
      return next;
      continue;
    end if;

    select p.entitlement_type
    into price_type
    from public.marketplace_prices p
    where p.variant_id = variant_record.id
      and p.active
      and p.active_to is null
    limit 1;

    -- No published price is not the same as a published free price only in the
    -- history; both mean "free" here.
    if price_type is null or price_type = 'FREE' then
      allowed := true;
      source := 'FREE';
      return next;
      continue;
    end if;

    if price_type = 'PLAN' then
      -- Read once per call, not once per key: the allowance is the same for
      -- every key, and `plan_remaining` must include what this batch has already
      -- granted so two PLAN keys cannot both take the last included slot.
      if not plan_remaining_known then
        -- `get_limit` raises for a feature that is not granted at all. A
        -- workspace with no plan has no included sections: that is a limit of
        -- zero, not an error worth showing a merchant. P0005 is "not granted",
        -- P0006 "not a numeric limit"; anything else is a real fault and is
        -- left to propagate.
        begin
          allowance := public.get_limit(target_workspace_id, 'sections.plan_included');
        exception
          when sqlstate 'P0005' then allowance := 0;
          when sqlstate 'P0006' then allowance := 0;
        end;

        select count(*)
        into consumed
        from public.workspace_library_items li
        where li.workspace_id = target_workspace_id
          and li.status = 'ACTIVE'
          and li.source = 'PLAN';

        -- Null means unlimited.
        plan_remaining := case
          when allowance is null then null
          else allowance - consumed
        end;
        plan_remaining_known := true;
      end if;

      if plan_remaining is null or plan_remaining > 0 then
        allowed := true;
        source := 'PLAN';

        if plan_remaining is not null then
          plan_remaining := plan_remaining - 1;
        end if;
      else
        allowed := false;
        reason := 'PLAN_LIMIT_REACHED';
      end if;

      return next;
      continue;
    end if;

    -- PURCHASE. Modelled so the paid slice needs no schema change; refused
    -- until then, with a reason distinct from "not in your plan".
    allowed := false;
    reason := 'PURCHASE_REQUIRED';
    return next;
  end loop;
end;
$$;

/**
 * Requirement 8.3's `canInstallSection(workspaceId, sectionVariantId)`.
 *
 * A thin wrapper over the batched function so there is still exactly one
 * implementation of the rule.
 */
create or replace function public.can_install_section(
  target_workspace_id uuid,
  target_variant_id uuid
)
returns table (allowed boolean, source text, reason text)
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  target_key text;
begin
  perform public.assert_usage_access(target_workspace_id);

  select v.registry_key
  into target_key
  from public.marketplace_variants v
  where v.id = target_variant_id;

  if target_key is null then
    raise exception 'Unknown marketplace variant' using errcode = '22023';
  end if;

  return query
  select c.allowed, c.source, c.reason
  from public.can_install_sections(target_workspace_id, array[target_key]) c;
end;
$$;

-- ---------------------------------------------------------------------------
-- The marketplace allowance
-- ---------------------------------------------------------------------------

/**
 * How many plan-included premium sections this workspace has and has used.
 *
 * The allowance is a count of active PLAN-source library rows, not a usage
 * counter. Ownership is a durable fact ("this workspace has this section"), not
 * something consumed per period, so the reserve/commit machinery is
 * deliberately not involved — and `try` is not needed because the only failure
 * is "not granted", which is a limit of zero.
 */
create or replace function public.workspace_marketplace_allowance(
  target_workspace_id uuid
)
returns table (hard_limit integer, used integer, remaining integer)
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  allowance integer;
  consumed integer;
begin
  perform public.assert_usage_access(target_workspace_id);

  begin
    allowance := public.get_limit(target_workspace_id, 'sections.plan_included');
  exception
    when sqlstate 'P0005' then allowance := 0;
    when sqlstate 'P0006' then allowance := 0;
  end;

  select count(*)
  into consumed
  from public.workspace_library_items li
  where li.workspace_id = target_workspace_id
    and li.status = 'ACTIVE'
    and li.source = 'PLAN';

  hard_limit := allowance;
  used := consumed;
  remaining := case
    when allowance is null then null
    else greatest(allowance - consumed, 0)
  end;

  return next;
end;
$$;

-- ---------------------------------------------------------------------------
-- Installations
-- ---------------------------------------------------------------------------

/**
 * Brings a store's recorded installations in line with the page document just
 * saved, and takes ownership of any section the save is adding.
 *
 * Two inputs, because they answer different questions:
 *
 *   - `target_registry_keys` is everything the document names. Placements are
 *     reconciled against it: present keys are installed, absent ones are marked
 *     removed. This is deliberately **not gated** — a section already on a page
 *     must keep working, so an operator promoting a variant to a paid tier, or a
 *     plan lapsing, cannot wedge a page that already uses it (requirement 8.4).
 *   - `target_new_registry_keys` is what the save is *adding*. Only these are
 *     gated, and only these create ownership, which is what makes "you cannot add
 *     a section you do not own" true without ever taking one away.
 *
 * The page document stays the source of truth for what renders. This exists so
 * "what does this workspace own" and "which stores use this section" can be
 * answered without parsing every draft in application code.
 *
 * Nothing is written when any *new* key is refused: installing half a page and
 * then failing would consume a plan slot for a document that was never stored.
 * The refusals are returned for the save path to report.
 *
 * The workspace row is locked before the allowance is counted. The allowance is
 * a count, so two saves adding the last included section at the same moment
 * would both read the same `used` value and both conclude they fit — the hazard
 * `reserve_usage` handles with a lock, handled the same way here. The partial
 * unique index on active library rows is the second line of defence.
 *
 * Idempotent: syncing the same document twice changes nothing.
 */
create or replace function public.sync_section_installations(
  target_workspace_id uuid,
  target_store_id uuid,
  target_registry_keys text[],
  target_new_registry_keys text[]
)
returns table (registry_key text, allowed boolean, source text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  decision record;
  refused boolean := false;
begin
  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized for this workspace' using errcode = '42501';
  end if;

  -- Serialise concurrent writes in this workspace. The two-key form is used
  -- deliberately: it lives in a separate lock space from the single-bigint locks
  -- `reserve_usage()` and `ensure_usage_period()` take, so the two can never
  -- collide however the hashes fall.
  perform pg_advisory_xact_lock(
    hashtext('marketplace'), hashtext(target_workspace_id::text)
  );

  if not exists (
    select 1
    from public.stores s
    where s.id = target_store_id
      and s.workspace_id = target_workspace_id
  ) then
    raise exception 'Unknown store for this workspace' using errcode = '22023';
  end if;

  -- Decide what is being added before writing anything.
  for decision in
    select * from public.can_install_sections(
      target_workspace_id, coalesce(target_new_registry_keys, '{}'::text[])
    )
  loop
    if decision.allowed is not true then
      refused := true;
      exit;
    end if;
  end loop;

  if not refused then
    -- Ownership for what is being added. FREE and PLAN are produced by using a
    -- section; GRANT and PURCHASE already have a row, which the gate proved.
    insert into public.workspace_library_items (
      workspace_id, variant_id, source, reason, granted_by
    )
    select
      target_workspace_id,
      v.id,
      d.source::public.library_source,
      'Added from the page editor',
      (select auth.uid())
    from public.can_install_sections(
      target_workspace_id, coalesce(target_new_registry_keys, '{}'::text[])
    ) d
    join public.marketplace_variants v on v.registry_key = d.registry_key
    where d.allowed and d.source in ('FREE', 'PLAN')
    on conflict (workspace_id, variant_id) where status = 'ACTIVE' do nothing;

    -- Placement, but only for keys this workspace may legitimately have placed:
    -- what the save is adding, what the workspace already owns, or a placement
    -- that already exists for this store. The page document is the source of
    -- truth, but this function is callable directly with an arbitrary key list,
    -- so without the filter a workspace ADMIN could record placements for
    -- sections they do not own and falsify "which stores use this section".
    insert into public.section_installations (
      workspace_id, store_id, variant_id, installed_by
    )
    select
      target_workspace_id,
      target_store_id,
      v.id,
      (select auth.uid())
    from public.marketplace_variants v
    where v.registry_key = any (coalesce(target_registry_keys, '{}'::text[]))
      and (
        v.registry_key = any (coalesce(target_new_registry_keys, '{}'::text[]))
        or exists (
          select 1
          from public.workspace_library_items li
          join public.marketplace_variants sibling on sibling.id = li.variant_id
          where li.workspace_id = target_workspace_id
            and li.status = 'ACTIVE'
            and sibling.item_id = v.item_id
        )
        or exists (
          select 1
          from public.section_installations existing
          where existing.store_id = target_store_id
            and existing.variant_id = v.id
        )
      )
    on conflict (store_id, variant_id) do update
      -- The original install moment is kept; only a return after removal
      -- refreshes it, so "installed three weeks ago" stays true across saves.
      set installed_at = case
            when public.section_installations.removed_at is not null then now()
            else public.section_installations.installed_at
          end,
          installed_by = case
            when public.section_installations.removed_at is not null
              then excluded.installed_by
            else public.section_installations.installed_by
          end,
          removed_at = null;

    -- Placements the document no longer names. Scoped to this store: the same
    -- section on another store is untouched.
    update public.section_installations si
    set removed_at = now()
    from public.marketplace_variants v
    where si.variant_id = v.id
      and si.workspace_id = target_workspace_id
      and si.store_id = target_store_id
      and si.removed_at is null
      and not (v.registry_key = any (coalesce(target_registry_keys, '{}'::text[])));
  end if;

  return query
  select * from public.can_install_sections(
    target_workspace_id, coalesce(target_new_registry_keys, '{}'::text[])
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Operator functions (requirement 13.4)
-- ---------------------------------------------------------------------------
-- Each is guarded by is_platform_admin() and writes an audit row, following the
-- pattern in admin_plans.sql. They are called with the operator's own session,
-- not the service role, because is_platform_admin() reads auth.uid().

/**
 * Publishes anything in the compiled registry that the catalogue does not have.
 *
 * The registry is code, so it cannot be read from SQL; the application sends its
 * contents and this reconciles the two. It **inserts only** — an existing entry
 * is left exactly as it is. That matters because the catalogue carries
 * operator-owned metadata (a name tweaked for marketing, a category, a
 * lifecycle, a price) and a sync is a routine action that must not quietly undo
 * an operator's work. Renaming an existing section is therefore an operator
 * edit, not a code change plus a sync.
 *
 * A newly merged section arrives as a published catalogue entry with no price
 * row, which the gate treats as FREE. Making it premium is a separate,
 * deliberate act from /admin/marketplace.
 */
create or replace function public.admin_sync_marketplace_catalog(
  p_variants jsonb
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  entry jsonb;
  entry_slug text;
  entry_name text;
  entry_id uuid;
  synced integer := 0;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_variants is null or jsonb_typeof(p_variants) <> 'array' then
    raise exception 'The catalogue payload must be an array' using errcode = '22023';
  end if;

  for entry in select * from jsonb_array_elements(p_variants)
  loop
    entry_slug := entry ->> 'itemSlug';
    entry_name := entry ->> 'name';

    if coalesce(trim(entry_slug), '') = '' or coalesce(trim(entry_name), '') = '' then
      raise exception 'A catalogue entry needs a slug and a name' using errcode = '22023';
    end if;

    -- Validated here rather than left to the NOT NULL constraints, which would
    -- report an opaque 23502 for what is really a malformed payload.
    if coalesce(trim(entry ->> 'component'), '') = ''
       or coalesce(trim(entry ->> 'variant'), '') = ''
       or coalesce(entry ->> 'version', '') !~ '^[0-9]+$' then
      raise exception 'Catalogue entry % needs a component, variant and version', trim(entry_slug)
        using errcode = '22023';
    end if;

    insert into public.marketplace_items (
      slug, name, description, category, tags, sort_order
    )
    values (
      trim(entry_slug),
      trim(entry_name),
      nullif(trim(coalesce(entry ->> 'description', '')), ''),
      coalesce(entry ->> 'category', 'OTHER'),
      coalesce(
        (select array_agg(value) from jsonb_array_elements_text(entry -> 'tags')),
        '{}'::text[]
      ),
      coalesce((entry ->> 'sortOrder')::integer, 0)
    )
    on conflict (slug) do nothing;

    select i.id into entry_id
    from public.marketplace_items i
    where i.slug = trim(entry_slug);

    insert into public.marketplace_variants (item_id, component, variant, version)
    values (
      entry_id,
      entry ->> 'component',
      entry ->> 'variant',
      (entry ->> 'version')::integer
    )
    on conflict (component, variant, version) do nothing;

    synced := synced + 1;
  end loop;

  insert into public.platform_audit_log (
    actor_id, actor_email, action, target_type, target_id, details
  )
  values (
    (select auth.uid()),
    (select p.email from public.profiles p where p.id = (select auth.uid())),
    'marketplace.catalog_synced',
    'marketplace',
    null,
    jsonb_build_object('variants', synced)
  );

  return synced;
end;
$$;

/**
 * Sets a variant's lifecycle and how it may be obtained.
 *
 * The price is closed and a new one written rather than edited, so what a
 * workspace agreed to remains on the record. `amount_minor` must be zero unless
 * the type is PURCHASE, which the table also enforces.
 */
create or replace function public.admin_save_marketplace_variant(
  p_variant_id uuid,
  p_lifecycle text,
  p_entitlement_type text,
  p_currency text default 'USD',
  p_amount_minor integer default 0
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_currency text;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_lifecycle not in ('DRAFT', 'PUBLISHED', 'RETIRED') then
    raise exception 'Unsupported lifecycle' using errcode = '22023';
  end if;

  if p_entitlement_type not in ('FREE', 'PLAN', 'PURCHASE') then
    raise exception 'Unsupported entitlement type' using errcode = '22023';
  end if;

  normalized_currency := upper(coalesce(nullif(trim(p_currency), ''), 'USD'));

  if normalized_currency !~ '^[A-Z]{3}$' then
    raise exception 'Currency looks like a three-letter code' using errcode = '22023';
  end if;

  if coalesce(p_amount_minor, 0) < 0
     or (p_entitlement_type <> 'PURCHASE' and coalesce(p_amount_minor, 0) <> 0) then
    raise exception 'Only a purchase can carry a price' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.marketplace_variants v where v.id = p_variant_id
  ) then
    raise exception 'Unknown marketplace variant' using errcode = '22023';
  end if;

  update public.marketplace_variants
  set lifecycle = p_lifecycle::public.marketplace_lifecycle
  where id = p_variant_id;

  update public.marketplace_prices
  set active = false,
      active_to = now()
  where variant_id = p_variant_id
    and active
    and active_to is null;

  insert into public.marketplace_prices (
    variant_id, entitlement_type, currency, amount_minor
  )
  values (
    p_variant_id,
    p_entitlement_type::public.marketplace_entitlement_type,
    normalized_currency,
    coalesce(p_amount_minor, 0)
  );

  insert into public.platform_audit_log (
    actor_id, actor_email, action, target_type, target_id, details
  )
  values (
    (select auth.uid()),
    (select p.email from public.profiles p where p.id = (select auth.uid())),
    'marketplace.variant_saved',
    'marketplace_variant',
    p_variant_id::text,
    jsonb_build_object(
      'lifecycle', p_lifecycle,
      'entitlementType', p_entitlement_type,
      'currency', normalized_currency,
      'amountMinor', coalesce(p_amount_minor, 0)
    )
  );

  return p_variant_id;
end;
$$;

/**
 * Gives a workspace a variant, with a reason.
 *
 * Idempotent and additive: if the workspace already owns the variant — on its
 * plan, say — the grant leaves that row alone and succeeds. Overwriting the
 * source would silently free or consume a plan slot as a side effect of an
 * unrelated operator action.
 */
create or replace function public.admin_grant_marketplace_variant(
  p_workspace_id uuid,
  p_variant_id uuid,
  p_reason text
)
returns public.workspace_library_items
language plpgsql
security definer
set search_path = ''
as $$
declare
  granted public.workspace_library_items;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A grant needs a reason' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.marketplace_variants v where v.id = p_variant_id
  ) then
    raise exception 'Unknown marketplace variant' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.workspaces w where w.id = p_workspace_id
  ) then
    raise exception 'Unknown workspace' using errcode = '22023';
  end if;

  insert into public.workspace_library_items (
    workspace_id, variant_id, source, reason, granted_by
  )
  values (
    p_workspace_id,
    p_variant_id,
    'GRANT',
    trim(p_reason),
    (select auth.uid())
  )
  on conflict (workspace_id, variant_id) where status = 'ACTIVE' do nothing;

  select *
  into granted
  from public.workspace_library_items li
  where li.workspace_id = p_workspace_id
    and li.variant_id = p_variant_id
    and li.status = 'ACTIVE';

  insert into public.platform_audit_log (
    actor_id, actor_email, action, target_type, target_id, details
  )
  values (
    (select auth.uid()),
    (select p.email from public.profiles p where p.id = (select auth.uid())),
    'marketplace.granted',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object(
      'variantId', p_variant_id,
      'reason', trim(p_reason)
    )
  );

  return granted;
end;
$$;

/**
 * Takes a grant back.
 *
 * Only a GRANT or PURCHASE row can be revoked. A FREE or PLAN row is a
 * consequence of the catalogue and the plan, so revoking it would be a lie that
 * reappears the next time the workspace installs the section — the operator is
 * told there is nothing to revoke instead.
 *
 * Existing installations are deliberately left in place: ownership and placement
 * are separate, and pulling a section out of a live page is a decision with its
 * own blast radius.
 */
create or replace function public.admin_revoke_marketplace_variant(
  p_workspace_id uuid,
  p_variant_id uuid,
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
    raise exception 'A revocation needs a reason' using errcode = '22023';
  end if;

  update public.workspace_library_items
  set status = 'REVOKED',
      revoked_at = now(),
      reason = trim(p_reason)
  where workspace_id = p_workspace_id
    and variant_id = p_variant_id
    and status = 'ACTIVE'
    and source in ('GRANT', 'PURCHASE');

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'This workspace has no granted or purchased entitlement to revoke'
      using errcode = '22023';
  end if;

  insert into public.platform_audit_log (
    actor_id, actor_email, action, target_type, target_id, details
  )
  values (
    (select auth.uid()),
    (select p.email from public.profiles p where p.id = (select auth.uid())),
    'marketplace.revoked',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object(
      'variantId', p_variant_id,
      'reason', trim(p_reason)
    )
  );
end;
$$;
