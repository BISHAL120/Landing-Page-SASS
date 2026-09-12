-- The platform domain becomes bikry.store.
--
-- It was baked into two places: the `PLATFORM_DOMAIN` constant, and
-- `create_store()`, which stamps `<subdomain>.<domain>` into the domains table -
-- that row is what `resolve_storefront` matches a request hostname against, so a
-- store created before this migration keeps serving on the old hostname until
-- the row is rewritten below.
--
-- The reserved-name list still contains 'launchlayer', which is harmless: it
-- only means one more label merchants cannot claim.

-- ---------------------------------------------------------------------------
-- 1. Stores created from here on get the new hostname
-- ---------------------------------------------------------------------------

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
  created_page_id uuid;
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

  if normalized_subdomain = any (array[
    'www', 'app', 'api', 'admin', 'dashboard', 'cdn', 'static', 'assets',
    'img', 'images', 'mail', 'smtp', 'imap', 'pop', 'ns', 'ns1', 'ns2',
    'dns', 'status', 'staging', 'stage', 'dev', 'test', 'sandbox', 'docs',
    'help', 'support', 'auth', 'login', 'signup', 'register', 'launchlayer',
    'localhost', 'ftp', 'git', 'internal', 'vpn', 'health'
  ]) then
    raise exception 'That web address is reserved' using errcode = '22023';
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
      normalized_subdomain || '.bikry.store',
      'SUBDOMAIN',
      'ACTIVE',
      true,
      now()
    );

    -- The storefront has something to resolve from this point on, and the
    -- editor has a draft to load.
    insert into public.pages (workspace_id, store_id, key)
    values (target_workspace_id, created.id, 'main')
    returning id into created_page_id;

    insert into public.page_drafts (workspace_id, store_id, page_id)
    values (target_workspace_id, created.id, created_page_id);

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

-- ---------------------------------------------------------------------------
-- 2. Stores created before it keep working
-- ---------------------------------------------------------------------------
-- A domains row is the only place a store's public hostname is recorded, so this
-- is the whole of the migration for existing stores. `like '%.launchlayer.store'`
-- is anchored on the dot so a subdomain that merely ends in those characters -
-- which the format constraint does not allow, but still - cannot be rewritten.
--
-- The canonical flag, status and verified_at are untouched: the hostname is
-- changing, not the verification the merchant did for it.

update public.domains
set hostname = replace(hostname, '.launchlayer.store', '.bikry.store')
where hostname like '%.launchlayer.store';

-- ---------------------------------------------------------------------------
-- 3. Anything still holding the old hostname
-- ---------------------------------------------------------------------------
-- Reported rather than raised. A leftover reference is not a reason to fail a
-- migration, but it is a reason for an operator to look - a store whose hostname
-- did not move is a store whose storefront has gone dark.

do $$
declare
  stragglers integer;
begin
  select count(*) into stragglers
  from public.domains
  where hostname like '%launchlayer.store';

  if stragglers > 0 then
    raise warning 'Still % domain row(s) on the old domain after the rewrite', stragglers;
  end if;
end;
$$;
