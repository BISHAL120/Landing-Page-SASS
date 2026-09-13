-- The operator console: enforcement predicates and the actions behind it.
--
-- Every action function here is SECURITY DEFINER, guarded by is_platform_admin(),
-- requires a reason, and writes one audit row through record_platform_audit(). A
-- reason is mandatory rather than nice to have: the audit log is the only record
-- of why a merchant lost access, and "no reason given" in that column is the same
-- as no record at all.

-- ---------------------------------------------------------------------------
-- 1. Enforcement: a suspended profile is not a user
-- ---------------------------------------------------------------------------
-- `workspaces.status` was already enforced (the join below has been here since
-- 20260914000001). `profiles.status` was not enforced anywhere: a suspended user
-- kept full use of every workspace, and a suspended operator kept the panel.
--
-- Both predicates now require an ACTIVE profile, so containment is a database
-- rule rather than a redirect. The service role is unaffected — it has no
-- auth.uid(), and scheduled work must keep running for a suspended tenant.

create or replace function public.is_workspace_member(
  target_workspace_id uuid,
  min_role public.workspace_role default 'STAFF'
)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1
    from public.workspace_memberships m
    join public.workspaces w on w.id = m.workspace_id
    join public.profiles p on p.id = m.user_id
    where m.workspace_id = target_workspace_id
      and m.user_id = (select auth.uid())
      and m.status = 'ACTIVE'
      and w.status = 'ACTIVE'
      and p.status = 'ACTIVE'
      and case min_role
        when 'OWNER' then m.role = 'OWNER'
        when 'ADMIN' then m.role in ('OWNER', 'ADMIN')
        else m.role in ('OWNER', 'ADMIN', 'STAFF')
      end
  );
$$;

create or replace function public.is_platform_admin()
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1
    from public.platform_admins a
    join public.profiles p on p.id = a.user_id
    where a.user_id = (select auth.uid())
      and a.revoked_at is null
      and p.status = 'ACTIVE'
  );
$$;

-- ---------------------------------------------------------------------------
-- 2. A merchant cannot lift a store suspension
-- ---------------------------------------------------------------------------
-- `publish_page` already refuses to promote a SUSPENDED store, and
-- `resolve_storefront` serves only a PUBLISHED store. The remaining door was the
-- table-wide UPDATE grant on `stores`: an ADMIN could simply write
-- `status = 'PUBLISHED'` by hand. Update is now granted per column, as it already
-- is for `workspaces` and `profiles`.
--
-- `status` is the suspension switch, `subdomain` is a routing key that must be
-- checked for availability, and `currency` is fixed once orders exist — all three
-- change only through an RPC. Nothing in the application updates this table
-- directly today; these are the columns a tenant may legitimately edit.

revoke update on table public.stores from authenticated;
grant update (name, locale, timezone) on table public.stores to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Suspension state, readable by the person it affects
-- ---------------------------------------------------------------------------
-- A suspended workspace is invisible to its own members: the select policy runs
-- through is_workspace_member, which is false. That is the point of the
-- suspension, but it means the merchant gets bounced to /onboarding with no
-- explanation instead of being told what happened.
--
-- This returns the status and reason to a caller who holds an ACTIVE membership,
-- *ignoring the workspace's own status*, and nothing else. It is not a way to
-- read a workspace they do not belong to: the membership check is the filter.

create or replace function public.workspace_access_state(p_slug text)
returns table (workspace_id uuid, status text, suspended_reason text)
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  if (select auth.uid()) is null then
    return;
  end if;

  return query
  select w.id, w.status::text, w.suspended_reason
  from public.workspaces w
  join public.workspace_memberships m on m.workspace_id = w.id
  where w.slug = lower(trim(coalesce(p_slug, '')))
    and m.user_id = (select auth.uid())
    and m.status = 'ACTIVE'
  limit 1;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. The audit helper
-- ---------------------------------------------------------------------------
-- Inlined into ten functions, one of them eventually forgets. Guarded here as
-- well as in the callers, so an unguarded caller still cannot write history.

create or replace function public.record_platform_audit(
  p_action text,
  p_target_type text,
  p_target_id text,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  insert into public.platform_audit_log (
    actor_id, actor_email, action, target_type, target_id, details
  )
  values (
    (select auth.uid()),
    (select p.email from public.profiles p where p.id = (select auth.uid())),
    p_action,
    p_target_type,
    p_target_id,
    coalesce(p_details, '{}'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Workspace suspension
-- ---------------------------------------------------------------------------

create or replace function public.admin_suspend_workspace(
  p_workspace_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A suspension needs a reason' using errcode = '22023';
  end if;

  if length(trim(p_reason)) > 500 then
    raise exception 'Keep the reason under 500 characters' using errcode = '22023';
  end if;

  -- A workspace awaiting deletion is not suspendable: overwriting its status
  -- would erase the deletion intent, and `admin_reactivate_workspace` only
  -- restores a genuinely SUSPENDED row, so it could never be undone.
  if not exists (
    select 1 from public.workspaces w
    where w.id = p_workspace_id and w.status <> 'PENDING_DELETION'
  ) then
    raise exception 'This workspace cannot be suspended'
      using errcode = '22023';
  end if;

  -- Suspending an already-suspended workspace is allowed: the reason may need
  -- correcting. Only reactivation clears it.
  update public.workspaces
  set status = 'SUSPENDED',
      suspended_at = now(),
      suspended_reason = trim(p_reason)
  where id = p_workspace_id;

  perform public.record_platform_audit(
    'workspace.suspended',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object('reason', trim(p_reason))
  );
end;
$$;

create or replace function public.admin_reactivate_workspace(
  p_workspace_id uuid,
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
    raise exception 'A reactivation needs a reason' using errcode = '22023';
  end if;

  -- Only a SUSPENDED workspace comes back. A workspace awaiting deletion must
  -- not be quietly restored to service by a function meant for suspension.
  update public.workspaces
  set status = 'ACTIVE',
      suspended_at = null,
      suspended_reason = null
  where id = p_workspace_id
    and status = 'SUSPENDED';

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'This workspace is not suspended' using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'workspace.reactivated',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object('reason', trim(p_reason))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Profile suspension
-- ---------------------------------------------------------------------------

create or replace function public.admin_suspend_profile(
  p_user_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A suspension needs a reason' using errcode = '22023';
  end if;

  if length(trim(p_reason)) > 500 then
    raise exception 'Keep the reason under 500 characters' using errcode = '22023';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'Unknown account' using errcode = '22023';
  end if;

  -- Suspending yourself would flip your own profile status and then fail the
  -- audit call's `is_platform_admin()` re-check, surfacing a confusing 42501.
  -- Refuse it explicitly instead, and let another operator do it.
  if p_user_id = (select auth.uid()) then
    raise exception 'You cannot suspend your own account' using errcode = '22023';
  end if;

  update public.profiles
  set status = 'SUSPENDED',
      suspended_at = now(),
      suspended_reason = trim(p_reason)
  where id = p_user_id;

  perform public.record_platform_audit(
    'profile.suspended',
    'profile',
    p_user_id::text,
    jsonb_build_object('reason', trim(p_reason))
  );
end;
$$;

create or replace function public.admin_reactivate_profile(
  p_user_id uuid,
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
    raise exception 'A reactivation needs a reason' using errcode = '22023';
  end if;

  update public.profiles
  set status = 'ACTIVE',
      suspended_at = null,
      suspended_reason = null
  where id = p_user_id
    and status = 'SUSPENDED';

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'This account is not suspended' using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'profile.reactivated',
    'profile',
    p_user_id::text,
    jsonb_build_object('reason', trim(p_reason))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Store suspension
-- ---------------------------------------------------------------------------
-- Stores carry no reason column: a suspended storefront has no screen to explain
-- itself on, and the reason lives in the audit log with the operator who set it.

create or replace function public.admin_suspend_store(
  p_store_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A suspension needs a reason' using errcode = '22023';
  end if;

  if length(trim(p_reason)) > 500 then
    raise exception 'Keep the reason under 500 characters' using errcode = '22023';
  end if;

  if not exists (select 1 from public.stores s where s.id = p_store_id) then
    raise exception 'Unknown store' using errcode = '22023';
  end if;

  update public.stores
  set status = 'SUSPENDED'
  where id = p_store_id;

  perform public.record_platform_audit(
    'store.suspended',
    'store',
    p_store_id::text,
    jsonb_build_object('reason', trim(p_reason))
  );
end;
$$;

create or replace function public.admin_reactivate_store(
  p_store_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  has_live_publication boolean;
  affected integer;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A reactivation needs a reason' using errcode = '22023';
  end if;

  -- Restore what the store had: live again if a publication is still live,
  -- otherwise back to the merchant's hands. Never straight to PUBLISHED without a
  -- publication behind it — that would be a storefront with nothing to serve.
  select exists (
    select 1
    from public.pages pg
    join public.publications pub on pub.id = pg.current_publication_id
    where pg.store_id = p_store_id
      -- `resolve_storefront` serves only the 'main' page, so the store is only
      -- genuinely live if that page has a live publication.
      and pg.key = 'main'
      and pub.retired_at is null
  )
  into has_live_publication;

  update public.stores
  set status = case
        when has_live_publication then 'PUBLISHED'::public.store_status
        else 'UNPUBLISHED'::public.store_status
      end
  where id = p_store_id
    and status = 'SUSPENDED';

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'This store is not suspended' using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'store.reactivated',
    'store',
    p_store_id::text,
    jsonb_build_object('reason', trim(p_reason), 'restoredTo', case when has_live_publication then 'PUBLISHED' else 'UNPUBLISHED' end)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Entitlement grants
-- ---------------------------------------------------------------------------
-- `get_entitlement` takes the newest active grant, and there is no unique
-- constraint, so granting revokes the previous active grant for that key first.
-- Without that, "revoke the grant" would be ambiguous and an older value could
-- resurface.

create or replace function public.admin_grant_feature(
  p_workspace_id uuid,
  p_feature_key text,
  p_value jsonb,
  p_reason text,
  p_ends_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  feature_type public.feature_value_type;
  new_grant_id uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A grant needs a reason' using errcode = '22023';
  end if;

  if not exists (select 1 from public.workspaces w where w.id = p_workspace_id) then
    raise exception 'Unknown workspace' using errcode = '22023';
  end if;

  if p_ends_at is not null and p_ends_at <= now() then
    raise exception 'The expiry must be in the future' using errcode = '22023';
  end if;

  select fd.value_type into feature_type
  from public.feature_definitions fd
  where fd.key = p_feature_key;

  if feature_type is null then
    raise exception 'Unknown feature %', p_feature_key using errcode = '22023';
  end if;

  -- A JSON null is how "unlimited" is spelled, and it is only meaningful for a
  -- numeric feature. PostgREST decodes a JSON null argument to *SQL* NULL (a
  -- `jsonb` parameter does not preserve the JSON null through `json_to_record`),
  -- so normalise it back to the one representation the `jsonb not null` column
  -- can store. Without this the "unlimited" control always failed here.
  if p_value is null then
    p_value := 'null'::jsonb;
  end if;

  -- Everything must match the feature's declared type, or the value would be
  -- stored and then silently unreadable.
  if jsonb_typeof(p_value) = 'null' then
    if feature_type not in ('INTEGER', 'DECIMAL') then
      raise exception 'Only a numeric feature can be unlimited' using errcode = '22023';
    end if;
  else
    if feature_type = 'BOOLEAN' and jsonb_typeof(p_value) <> 'boolean' then
      raise exception 'This feature takes true or false' using errcode = '22023';
    end if;

    if feature_type = 'ENUM' and jsonb_typeof(p_value) <> 'string' then
      raise exception 'This feature takes a named value' using errcode = '22023';
    end if;

    if feature_type in ('INTEGER', 'DECIMAL') then
      if jsonb_typeof(p_value) <> 'number' then
        raise exception 'This feature takes a number' using errcode = '22023';
      end if;

      if feature_type = 'INTEGER'
         and (p_value)::text::numeric <> trunc((p_value)::text::numeric) then
        raise exception 'This feature takes a whole number' using errcode = '22023';
      end if;

      if (p_value)::text::numeric < 0 then
        raise exception 'A limit cannot be negative' using errcode = '22023';
      end if;
    end if;
  end if;

  -- Only one grant per key may be active, and the revoke-then-insert below is
  -- not atomic on its own: two concurrent grants would both insert. Serialise
  -- them, the same way reserve_usage does for a reservation.
  perform pg_advisory_xact_lock(
    hashtext('entitlement:' || p_workspace_id::text || ':' || p_feature_key)
  );

  update public.entitlement_grants
  set revoked_at = now()
  where workspace_id = p_workspace_id
    and feature_key = p_feature_key
    and revoked_at is null;

  insert into public.entitlement_grants (
    workspace_id, feature_key, value, reason, issued_by, ends_at
  )
  values (
    p_workspace_id,
    p_feature_key,
    p_value,
    trim(p_reason),
    (select auth.uid()),
    p_ends_at
  )
  returning id into new_grant_id;

  perform public.record_platform_audit(
    'feature.granted',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object(
      'featureKey', p_feature_key,
      'value', p_value,
      'endsAt', p_ends_at,
      'reason', trim(p_reason)
    )
  );

  return new_grant_id;
end;
$$;

create or replace function public.admin_revoke_feature(
  p_workspace_id uuid,
  p_feature_key text,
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

  update public.entitlement_grants
  set revoked_at = now()
  where workspace_id = p_workspace_id
    and feature_key = p_feature_key
    and revoked_at is null;

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'This workspace has no active grant for that feature'
      using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'feature.revoked',
    'workspace',
    p_workspace_id::text,
    jsonb_build_object('featureKey', p_feature_key, 'reason', trim(p_reason))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Retrying a failed job
-- ---------------------------------------------------------------------------
-- `claim_outbox_events` only picks up PENDING and FAILED rows, and
-- `settle_outbox_event` never moves a DEAD_LETTER row again — so without this a
-- dead letter is a permanent one. `attempts` is reset deliberately: a job that
-- finally gets attention deserves the full retry budget rather than one attempt
-- before dying again.

create or replace function public.admin_retry_outbox_event(
  p_event_id uuid,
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

  if not exists (select 1 from public.tenant_outbox_events e where e.id = p_event_id) then
    raise exception 'Unknown job' using errcode = '22023';
  end if;

  update public.tenant_outbox_events
  set status = 'PENDING',
      attempts = 0,
      available_at = now(),
      last_error = null
  where id = p_event_id
    and status in ('FAILED', 'DEAD_LETTER');

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'Only a failed or dead-lettered job can be retried'
      using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'job.retried',
    'outbox_event',
    p_event_id::text,
    jsonb_build_object('reason', trim(p_reason))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
-- `public` is revoked explicitly because PostgreSQL grants EXECUTE to PUBLIC by
-- default, which would expose every one of these to anon.

revoke execute on function public.workspace_access_state(text) from public, anon;
grant execute on function public.workspace_access_state(text) to authenticated;

-- Internal: only the guarded functions above call this, and nothing in the
-- application should be able to write an audit row directly.
revoke execute on function public.record_platform_audit(text, text, text, jsonb) from public, anon, authenticated;

revoke execute on function public.admin_suspend_workspace(uuid, text) from public, anon;
grant execute on function public.admin_suspend_workspace(uuid, text) to authenticated, service_role;

revoke execute on function public.admin_reactivate_workspace(uuid, text) from public, anon;
grant execute on function public.admin_reactivate_workspace(uuid, text) to authenticated, service_role;

revoke execute on function public.admin_suspend_profile(uuid, text) from public, anon;
grant execute on function public.admin_suspend_profile(uuid, text) to authenticated, service_role;

revoke execute on function public.admin_reactivate_profile(uuid, text) from public, anon;
grant execute on function public.admin_reactivate_profile(uuid, text) to authenticated, service_role;

revoke execute on function public.admin_suspend_store(uuid, text) from public, anon;
grant execute on function public.admin_suspend_store(uuid, text) to authenticated, service_role;

revoke execute on function public.admin_reactivate_store(uuid, text) from public, anon;
grant execute on function public.admin_reactivate_store(uuid, text) to authenticated, service_role;

revoke execute on function public.admin_grant_feature(uuid, text, jsonb, text, timestamptz) from public, anon;
grant execute on function public.admin_grant_feature(uuid, text, jsonb, text, timestamptz) to authenticated, service_role;

revoke execute on function public.admin_revoke_feature(uuid, text, text) from public, anon;
grant execute on function public.admin_revoke_feature(uuid, text, text) to authenticated, service_role;

revoke execute on function public.admin_retry_outbox_event(uuid, text) from public, anon;
grant execute on function public.admin_retry_outbox_event(uuid, text) to authenticated, service_role;
