-- Every store gets a page, and every page gets a draft.
--
-- A page row is the anchor for the editor, publishing and the storefront read
-- path, so it must exist from the moment the store does. The draft starts empty
-- rather than seeded with sections: the starter layout is registry-driven
-- TypeScript, and duplicating it here would let the two definitions drift apart
-- with nothing to catch it. The editor offers the template explicitly instead.

-- ---------------------------------------------------------------------------
-- Backfill
-- ---------------------------------------------------------------------------
-- Stores created before this migration have no page. The draft document is left
-- exactly as the table default so the initial state is identical whether a store
-- was created before or after this change.

insert into public.pages (workspace_id, store_id, key)
select s.workspace_id, s.id, 'main'
from public.stores s
where not exists (
  select 1 from public.pages p where p.store_id = s.id and p.key = 'main'
);

insert into public.page_drafts (workspace_id, store_id, page_id)
select p.workspace_id, p.store_id, p.id
from public.pages p
where not exists (
  select 1 from public.page_drafts d where d.page_id = p.id
);

-- ---------------------------------------------------------------------------
-- create_store
-- ---------------------------------------------------------------------------
-- Replaced to create the page and its empty draft inside the same transaction.
-- Without this, a store could exist in a state where the dashboard links to an
-- editor that has nothing to load.
--
-- Everything else about this function is unchanged; see
-- 20260912000002_store_functions.sql for the original reasoning.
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

revoke execute on function public.create_store(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.create_store(uuid, text, text, text, text, text, text) to authenticated;
