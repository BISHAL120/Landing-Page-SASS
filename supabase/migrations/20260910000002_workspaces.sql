-- Workspace tenancy.
--
-- A workspace is the unit of ownership for everything a merchant has: stores,
-- subscriptions, entitlements, orders and customers. Every tenant-owned row in
-- later migrations carries a workspace_id that traces back to this table.

create type public.workspace_status as enum (
  'ACTIVE',
  'SUSPENDED',
  'PENDING_DELETION'
);

create type public.workspace_role as enum ('OWNER', 'ADMIN', 'STAFF');

create type public.membership_status as enum ('ACTIVE', 'INVITED', 'SUSPENDED');

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  status public.workspace_status not null default 'ACTIVE',
  timezone text not null default 'UTC',
  created_by uuid not null references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint workspaces_slug_format check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$')
);

create index workspaces_created_by_idx on public.workspaces (created_by);

create trigger workspaces_set_updated_at
  before update on public.workspaces
  for each row
  execute function public.set_updated_at();

create table public.workspace_memberships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.workspace_role not null default 'STAFF',
  status public.membership_status not null default 'ACTIVE',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint workspace_memberships_unique_user unique (workspace_id, user_id)
);

-- Drives the "which workspaces can this user see" query on every dashboard load.
create index workspace_memberships_user_idx
  on public.workspace_memberships (user_id, status);

create index workspace_memberships_workspace_idx
  on public.workspace_memberships (workspace_id, status);

create trigger workspace_memberships_set_updated_at
  before update on public.workspace_memberships
  for each row
  execute function public.set_updated_at();

-- A workspace with no active owner can no longer be managed by anyone: nobody
-- is left who can invite, transfer ownership or manage billing. Block the
-- transition rather than discovering it later.
create or replace function public.protect_last_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  other_owners integer;
begin
  if tg_op = 'DELETE' then
    -- Deleting the workspace cascades into this table; that is legitimate.
    if not exists (
      select 1 from public.workspaces w where w.id = old.workspace_id
    ) then
      return old;
    end if;

    if old.role <> 'OWNER' or old.status <> 'ACTIVE' then
      return old;
    end if;
  else
    if old.role <> 'OWNER' or old.status <> 'ACTIVE' then
      return new;
    end if;

    if new.role = 'OWNER' and new.status = 'ACTIVE' then
      return new;
    end if;
  end if;

  -- Serialise concurrent owner changes. Without this, two owners demoting
  -- themselves at the same time each see the other as still active and both
  -- commit, leaving the workspace with no owner at all.
  perform 1
  from public.workspaces w
  where w.id = old.workspace_id
  for update;

  select count(*) into other_owners
  from public.workspace_memberships m
  where m.workspace_id = old.workspace_id
    and m.role = 'OWNER'
    and m.status = 'ACTIVE'
    and m.id <> old.id;

  if other_owners = 0 then
    raise exception 'A workspace must keep at least one active owner'
      using errcode = 'P0001';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger workspace_memberships_protect_last_owner
  before delete or update on public.workspace_memberships
  for each row
  execute function public.protect_last_owner();

create table public.workspace_invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text not null,
  role public.workspace_role not null default 'STAFF',
  -- Only the SHA-256 hash of the token is stored, so a database leak cannot be
  -- replayed against the invitation links that were emailed out.
  token_hash text not null unique,
  invited_by uuid not null references public.profiles (id) on delete restrict,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index workspace_invitations_workspace_idx
  on public.workspace_invitations (workspace_id, created_at desc);

create index workspace_invitations_email_idx
  on public.workspace_invitations (lower(email));
