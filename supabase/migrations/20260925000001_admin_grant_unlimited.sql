-- The "unlimited" grant path never reached a database that was migrated rather
-- than reset.
--
-- `20260920000002_admin_console_functions.sql` was corrected in place to
-- normalise the SQL NULL that PostgREST delivers for a JSON null argument back
-- to the `'null'::jsonb` this schema stores as "unlimited" - and to serialise
-- concurrent grants for one key. But that migration had already been applied by
-- the time the correction was made. Supabase records migrations by version and
-- never re-runs an applied one, so the edit is invisible to `db:push`: a fresh
-- `db:reset` builds the corrected function, while every already-migrated
-- database keeps the old one that raised 'A grant needs a value'.
--
-- `20260920000004_entitlement_unlimited.sql` corrected the readers
-- (`can_use_feature`, `get_limit`) and the plan writer (`admin_save_plan`) the
-- same way, but not this function. So the operator's "Unlimited" control failed
-- on exactly the databases that matter.
--
-- This migration carries that correction on its own version, so it reaches the
-- databases the edit could not. The body is the one from the corrected
-- `20260920000002`, verbatim.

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

revoke execute on function public.admin_grant_feature(uuid, text, jsonb, text, timestamptz)
  from public, anon;
grant execute on function public.admin_grant_feature(uuid, text, jsonb, text, timestamptz)
  to authenticated, service_role;
