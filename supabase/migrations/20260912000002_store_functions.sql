-- Store creation, and the lookups needed before one can be created.

-- Is a store subdomain free?
--
-- SECURITY DEFINER because the store holding the name is invisible under RLS to
-- somebody who is not a member of its workspace. Callable by any signed-in
-- user: the answer is a single boolean about a name, which is what the form
-- needs before an account exists in that workspace.
create or replace function public.store_subdomain_available(candidate_subdomain text)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select not exists (
    select 1
    from public.stores s
    where s.subdomain = lower(trim(candidate_subdomain))
  );
$$;

-- Creates a store together with everything that must exist alongside it.
--
-- Runs as one transaction for the same reason workspace provisioning does: a
-- store without its settings row, subdomain mapping or owner attribution is a
-- half-built record that the dashboard cannot repair.
--
-- The store limit is enforced through the shared usage reservation, so two
-- simultaneous "create store" requests cannot both consume the last slot
-- (requirement 8.4).
create or replace function public.create_store(
  target_workspace_id uuid,
  store_name text,
  store_subdomain text,
  store_currency text default 'USD',
  store_locale text default 'en',
  store_timezone text default 'UTC',
  idempotency_key text default null
)
returns public.stores
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  normalized_subdomain text := lower(trim(store_subdomain));
  normalized_name text := trim(store_name);
  reservation_id uuid;
  created public.stores;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  -- Only a member with store.create may add a store. Checked here rather than
  -- in the caller so the rule cannot be bypassed by a different entry point.
  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized to create stores in this workspace'
      using errcode = '42501';
  end if;

  if normalized_name = '' then
    raise exception 'A store name is required' using errcode = '22023';
  end if;

  if normalized_subdomain !~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$' then
    raise exception 'Subdomain must be 3-40 characters of lowercase letters, numbers and hyphens'
      using errcode = '22023';
  end if;

  if upper(store_currency) !~ '^[A-Z]{3}$' then
    raise exception 'Currency must be a three-letter code' using errcode = '22023';
  end if;

  -- Hold a store slot before doing any work. If anything below fails, the
  -- reservation is released so the workspace does not silently lose quota.
  reservation_id := public.reserve_usage(
    target_workspace_id,
    'stores.max',
    1,
    coalesce(idempotency_key, 'store:' || gen_random_uuid()::text)
  );

  begin
    insert into public.stores (
      workspace_id, name, subdomain, currency, locale, timezone, created_by
    )
    values (
      target_workspace_id,
      normalized_name,
      normalized_subdomain,
      upper(store_currency),
      store_locale,
      store_timezone,
      current_user_id
    )
    returning * into created;

    insert into public.store_settings (store_id, workspace_id)
    values (created.id, target_workspace_id);

    -- The platform subdomain is created immediately and marked ACTIVE: it needs
    -- no external verification, unlike a custom domain.
    insert into public.domains (
      workspace_id, store_id, hostname, type, status, is_canonical, verified_at
    )
    values (
      target_workspace_id,
      created.id,
      normalized_subdomain || '.launchlayer.store',
      'SUBDOMAIN',
      'ACTIVE',
      true,
      now()
    );

    update public.usage_reservations
    set resource_id = created.id::text
    where id = reservation_id;
  exception
    when unique_violation then
      -- Release before re-raising: the slot was never actually used.
      perform public.release_usage(reservation_id);
      raise exception 'That web address is already taken'
        using errcode = '23505';
    when others then
      perform public.release_usage(reservation_id);
      raise;
  end;

  perform public.commit_usage(reservation_id, created.id::text);

  return created;
end;
$$;

revoke execute on function public.store_subdomain_available(text) from public, anon;
grant execute on function public.store_subdomain_available(text) to authenticated;

revoke execute on function public.create_store(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.create_store(uuid, text, text, text, text, text, text) to authenticated;
