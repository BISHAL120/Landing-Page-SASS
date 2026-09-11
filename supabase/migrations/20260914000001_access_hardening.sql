-- Access hardening.
--
-- Closes the places where a tenant could reach past their own data, undo a
-- platform decision, or grind a guessable secret. Nothing here loosens an
-- existing rule: every change either removes a privilege or adds a check.

-- ---------------------------------------------------------------------------
-- 1. A suspended workspace stops working everywhere
-- ---------------------------------------------------------------------------
-- `is_workspace_member` is the single chokepoint every policy and every
-- privileged function calls. Enforcing the workspace's own status here means an
-- operator suspension cannot be forgotten at one of the call sites, and a
-- workspace pending deletion stops accepting writes immediately.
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
    where m.workspace_id = target_workspace_id
      and m.user_id = (select auth.uid())
      and m.status = 'ACTIVE'
      and w.status = 'ACTIVE'
      and case min_role
        when 'OWNER' then m.role = 'OWNER'
        when 'ADMIN' then m.role in ('OWNER', 'ADMIN')
        else m.role in ('OWNER', 'ADMIN', 'STAFF')
      end
  );
$$;

-- ---------------------------------------------------------------------------
-- 2. Platform-controlled workspace fields are not editable by a tenant
-- ---------------------------------------------------------------------------
-- `status` is the operator suspension switch, `slug` is the routing key and
-- `created_by` is attribution. A table-wide UPDATE let an ADMIN flip any of
-- them. Update is granted per column, matching the treatment of
-- `profiles.status` in 20260910000005_grants.sql.
revoke update on table public.workspaces from authenticated;
grant update (name, timezone) on table public.workspaces to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Custom domains are only ever activated by a verified flow
-- ---------------------------------------------------------------------------
-- The registry is authoritative for which hostname serves which store, so a
-- tenant must not be able to write it directly: doing so would let an ADMIN
-- claim any hostname and have `resolve_storefront` serve their content for it,
-- with no DNS proof and no regard for the `domains.custom` entitlement.
--
-- Reads stay available to members. Writes must go through a SECURITY DEFINER
-- RPC that checks `can_use_feature(workspace_id, 'domains.custom')` and only
-- sets ACTIVE once `verified_at` is recorded.
revoke insert, update, delete on table public.domains from authenticated;

drop policy if exists "domains_insert_admin" on public.domains;
drop policy if exists "domains_update_admin" on public.domains;
drop policy if exists "domains_delete_admin" on public.domains;

-- Belt and braces for any future write path: a custom hostname cannot be ACTIVE
-- without a verification timestamp. NOT VALID so pre-existing rows are left
-- alone; it still applies to every insert and update from here on.
alter table public.domains
  add constraint domains_custom_requires_verification
  check (type <> 'CUSTOM' or status <> 'ACTIVE' or verified_at is not null)
  not valid;

-- ---------------------------------------------------------------------------
-- 4. Accepting an invitation never lowers an existing role
-- ---------------------------------------------------------------------------
-- Replaces 20260910000003_functions.sql. Previously any existing membership was
-- overwritten with the invited role, so an OWNER accepting a STAFF invitation
-- (or a re-issued invite) was silently demoted and ownership could be stripped.
-- The stored row now keeps the higher of the two roles.
--
-- The invitation row is locked FOR UPDATE so two concurrent accepts cannot both
-- read it as unconsumed; the second one re-reads after the first commits and
-- finds `accepted_at` set, which the WHERE clause filters out.
create or replace function public.accept_invitation(invitation_token_hash text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  current_email text;
  invitation public.workspace_invitations;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  -- Read the identity from the verified JWT rather than profiles.email: the
  -- mirrored column is written once at signup, so it goes stale as soon as
  -- somebody changes their email address in Supabase Auth.
  current_email := lower(coalesce(auth.jwt() ->> 'email', ''));

  select * into invitation
  from public.workspace_invitations i
  where i.token_hash = invitation_token_hash
    and i.accepted_at is null
    and i.revoked_at is null
    and i.expires_at > now()
  for update;

  if invitation.id is null then
    raise exception 'This invitation is invalid or has expired' using errcode = 'P0002';
  end if;

  -- `is distinct from` rather than `<>` so a missing profile email still fails.
  if lower(invitation.email) is distinct from current_email then
    raise exception 'This invitation was issued to a different email address'
      using errcode = '42501';
  end if;

  insert into public.workspace_memberships (workspace_id, user_id, role, status)
  values (invitation.workspace_id, current_user_id, invitation.role, 'ACTIVE')
  on conflict (workspace_id, user_id) do update
    set role = case
          when public.workspace_memberships.role = 'OWNER'
            or excluded.role = 'OWNER' then 'OWNER'::public.workspace_role
          when public.workspace_memberships.role = 'ADMIN'
            or excluded.role = 'ADMIN' then 'ADMIN'::public.workspace_role
          else 'STAFF'::public.workspace_role
        end,
        status = 'ACTIVE';

  update public.workspace_invitations
  set accepted_at = now()
  where id = invitation.id;

  return invitation.workspace_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. A duplicate profile email must not abort a signup
-- ---------------------------------------------------------------------------
-- `profiles_email_lower_key` is unique on lower(email), but `on conflict (id)`
-- only covers the primary key. Two auth accounts whose addresses differ only by
-- case therefore raised a unique violation inside a trigger on `auth.users`,
-- which fails the whole signup with an opaque error. The profile is a mirror of
-- `auth.users`, so it is the mirror that gives way, not the account.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into public.profiles (id, email, full_name)
    values (
      new.id,
      new.email,
      nullif(new.raw_user_meta_data ->> 'full_name', '')
    )
    on conflict (id) do nothing;
  exception
    when unique_violation then
      null;
  end;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Attempt throttling for guessable authenticated operations
-- ---------------------------------------------------------------------------
-- A six-digit TOTP is guessable given a leaked password, so verification needs
-- a per-account attempt cap that a client cannot reset. Counters live in the
-- database because an in-process limiter is per-instance and forgets on deploy.
--
-- Deliberately not granted to `anon`: sign-in is already rate limited by
-- Supabase Auth, and an unauthenticated caller could otherwise burn a known
-- account's budget as a denial-of-service.
create table if not exists public.auth_attempts (
  key_hash text primary key,
  window_started_at timestamptz not null default now(),
  attempts integer not null default 0,

  constraint auth_attempts_attempts_non_negative check (attempts >= 0)
);

alter table public.auth_attempts enable row level security;

-- No policies and no grants: only the SECURITY DEFINER function below touches
-- this table.
revoke all on table public.auth_attempts from anon, authenticated;

create or replace function public.consume_auth_attempt(
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_attempts integer;
begin
  -- A malformed call must not read as permission.
  if p_key is null or length(p_key) = 0
    or p_limit is null or p_limit < 1
    or p_window_seconds is null or p_window_seconds < 1 then
    return false;
  end if;

  insert into public.auth_attempts (key_hash, window_started_at, attempts)
  values (p_key, v_now, 1)
  on conflict (key_hash) do update
    set attempts = case
          when public.auth_attempts.window_started_at
            <= v_now - make_interval(secs => p_window_seconds)
            then 1
          else public.auth_attempts.attempts + 1
        end,
        window_started_at = case
          when public.auth_attempts.window_started_at
            <= v_now - make_interval(secs => p_window_seconds)
            then v_now
          else public.auth_attempts.window_started_at
        end
  returning attempts into v_attempts;

  return v_attempts <= p_limit;
end;
$$;

revoke execute on function public.consume_auth_attempt(text, integer, integer)
  from public, anon;
grant execute on function public.consume_auth_attempt(text, integer, integer)
  to authenticated;

-- A successful verification clears the budget, so an account that mistypes a
-- few codes is not locked out of its own second factor for the rest of the
-- window.
create or replace function public.clear_auth_attempts(p_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_key is null or length(p_key) = 0 then
    return;
  end if;

  delete from public.auth_attempts where key_hash = p_key;
end;
$$;

revoke execute on function public.clear_auth_attempts(text) from public, anon;
grant execute on function public.clear_auth_attempts(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. The service role is granted explicitly
-- ---------------------------------------------------------------------------
-- `auto_expose_new_tables = false` (supabase/config.toml) stops Supabase from
-- handing every new public table to the Data API roles automatically, which is
-- what makes the explicit grants in this schema meaningful rather than
-- decorative. The service role was relying on that automatic grant and would
-- otherwise lose access the moment the flag is set — including for the operator
-- scripts and the isolation tests that use it.
--
-- Granted here rather than left to a default: the role bypasses RLS by design,
-- so this changes nothing about tenant isolation, and a future table now
-- requires a deliberate grant instead of being world-readable by default.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant all on all functions in schema public to service_role;

-- ---------------------------------------------------------------------------
-- 8. Reserved subdomains
-- ---------------------------------------------------------------------------
-- Any hostname that is not the app's own is treated as a storefront, so a
-- merchant claiming `cdn` or `status` would own a hostname the platform needs
-- next (or one a visitor reasonably reads as official). Enforced in the table
-- as well as in `create_store` so no future code path can skip it.
alter table public.stores
  add constraint stores_subdomain_reserved
  check (
    subdomain <> all (array[
      'www', 'app', 'api', 'admin', 'dashboard', 'cdn', 'static', 'assets',
      'img', 'images', 'mail', 'smtp', 'imap', 'pop', 'ns', 'ns1', 'ns2',
      'dns', 'status', 'staging', 'stage', 'dev', 'test', 'sandbox', 'docs',
      'help', 'support', 'auth', 'login', 'signup', 'register', 'launchlayer',
      'localhost', 'ftp', 'git', 'internal', 'vpn', 'health'
    ])
  )
  not valid;

-- ---------------------------------------------------------------------------
-- create_store
-- ---------------------------------------------------------------------------
-- Replaces 20260913000004_store_page_seed.sql to add the reserved-name check
-- with a message a merchant can act on. Everything else is unchanged; see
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

revoke execute on function public.create_store(uuid, text, text, text, text, text, text)
  from public, anon;
grant execute on function public.create_store(uuid, text, text, text, text, text, text)
  to authenticated;
