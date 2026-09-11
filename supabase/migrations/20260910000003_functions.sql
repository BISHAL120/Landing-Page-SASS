-- Membership checks and the privileged bootstrap operations that cannot be
-- expressed with row level security alone.

-- Answers "is the current user a member of this workspace, at or above this
-- role?".
--
-- This must be SECURITY DEFINER. A policy on workspace_memberships that queries
-- workspace_memberships re-enters its own policy and recurses forever; running
-- the lookup here, outside RLS, breaks that cycle.
--
-- Wrapping auth.uid() in a subselect lets the planner evaluate it once per
-- statement instead of once per row.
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
    where m.workspace_id = target_workspace_id
      and m.user_id = (select auth.uid())
      and m.status = 'ACTIVE'
      and case min_role
        when 'OWNER' then m.role = 'OWNER'
        when 'ADMIN' then m.role in ('OWNER', 'ADMIN')
        else m.role in ('OWNER', 'ADMIN', 'STAFF')
      end
  );
$$;

-- Creates a workspace and its owner membership in one transaction.
--
-- This cannot be two client calls: the insert policy on workspace_memberships
-- requires ADMIN rights in the workspace, which the creator does not have until
-- the membership row exists.
create or replace function public.create_workspace(
  workspace_name text,
  workspace_slug text
)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  created public.workspaces;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  insert into public.workspaces (name, slug, created_by)
  values (workspace_name, workspace_slug, current_user_id)
  returning * into created;

  insert into public.workspace_memberships (workspace_id, user_id, role, status)
  values (created.id, current_user_id, 'OWNER', 'ACTIVE');

  return created;
end;
$$;

-- Invitation details for the accept screen, before the invitee is a member.
--
-- Scoped to the caller's own email so possessing a token is not enough to read
-- a workspace's details; the invitation has to actually be addressed to you.
create or replace function public.get_invitation(invitation_token_hash text)
returns table (
  invitation_id uuid,
  workspace_id uuid,
  workspace_name text,
  workspace_slug text,
  role public.workspace_role,
  email text,
  inviter_name text,
  expires_at timestamptz
)
language sql
security definer
set search_path = ''
stable
as $$
  select
    i.id,
    i.workspace_id,
    w.name,
    w.slug,
    i.role,
    i.email,
    p.full_name,
    i.expires_at
  from public.workspace_invitations i
  join public.workspaces w on w.id = i.workspace_id
  join public.profiles p on p.id = i.invited_by
  where i.token_hash = invitation_token_hash
    and i.accepted_at is null
    and i.revoked_at is null
    and i.expires_at > now()
    and lower(i.email) = lower(coalesce(auth.jwt() ->> 'email', ''));
$$;

-- Consumes an invitation and grants membership. Returns the workspace id.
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
    and i.expires_at > now();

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
    set role = excluded.role,
        status = 'ACTIVE';

  update public.workspace_invitations
  set accepted_at = now()
  where id = invitation.id;

  return invitation.workspace_id;
end;
$$;

-- Marks an invitation as revoked. Callable by the invitee without joining.
create or replace function public.decline_invitation(invitation_token_hash text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  current_email text;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  current_email := lower(coalesce(auth.jwt() ->> 'email', ''));

  update public.workspace_invitations i
  set revoked_at = now()
  where i.token_hash = invitation_token_hash
    and i.accepted_at is null
    and i.revoked_at is null
    and lower(i.email) is not distinct from current_email;

  if not found then
    raise exception 'This invitation is invalid or has expired' using errcode = 'P0002';
  end if;
end;
$$;
