-- The reserved-subdomain list follows the brand.
--
-- `bikry` joins it because `bikry.bikry.store` reads as an official hostname
-- even though the app itself only answers on the apex, www and app. The old
-- entry goes: leaving it would reserve a name nobody wants while failing to
-- reserve the one they might mistake for the platform.
--
-- `stores` already exists and every row satisfies the new list - the change
-- swaps one label for another - so the constraint can be replaced outright.
-- NOT VALID is carried over deliberately: it is how the constraint was declared
-- originally, and validating it here would scan every store for no benefit.

alter table public.stores
  drop constraint if exists stores_subdomain_reserved;

alter table public.stores
  add constraint stores_subdomain_reserved
  check (
    subdomain <> all (array[
      'www','app','api','admin','dashboard','cdn','static','assets','img',
      'images','mail','smtp','imap','pop','ns','ns1','ns2','dns','status',
      'staging','stage','dev','test','sandbox','docs','help','support','auth',
      'login','signup','register','bikry','localhost','ftp','git','internal',
      'vpn','health'
    ]::text[])
  ) not valid;

-- ---------------------------------------------------------------------------
-- The same list, inside the function that enforces it
-- ---------------------------------------------------------------------------
-- The constraint is the backstop; this is the check that produces a readable
-- error before an insert is attempted.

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
    'help', 'support', 'auth', 'login', 'signup', 'register', 'bikry',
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
