-- Row Level Security.
--
-- This is defence in depth. Application code still scopes every query by
-- workspace_id; RLS exists so that a mistake in that code cannot leak rows
-- across tenants.
--
-- With RLS enabled and no matching policy, access is denied, so anything not
-- explicitly granted below is unreachable.

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_memberships enable row level security;
alter table public.workspace_invitations enable row level security;

-- profiles -------------------------------------------------------------------
-- A profile is private to its owner. Other members are reached through the
-- workspace_memberships join, which only exposes ids.

create policy "profiles_select_own"
  on public.profiles
  for select
  to authenticated
  using (id = (select auth.uid()));

create policy "profiles_update_own"
  on public.profiles
  for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- workspaces -----------------------------------------------------------------

create policy "workspaces_select_member"
  on public.workspaces
  for select
  to authenticated
  using (public.is_workspace_member(id));

-- Workspace creation goes exclusively through public.create_workspace(), which
-- is SECURITY DEFINER and writes the owner membership in the same transaction.
-- Allowing direct inserts here would let a user create a workspace they are not
-- a member of - invisible to everyone, and still squatting the unique slug.
create policy "workspaces_update_admin"
  on public.workspaces
  for update
  to authenticated
  using (public.is_workspace_member(id, 'ADMIN'))
  with check (public.is_workspace_member(id, 'ADMIN'));

-- workspace_memberships ------------------------------------------------------

create policy "memberships_select_member"
  on public.workspace_memberships
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- An ADMIN manages ordinary members. Rows that are already OWNER, and rows
-- being written as OWNER, additionally require the actor to be an OWNER -
-- otherwise an admin could promote themselves or remove the owner.
--
-- Reaching any of these policies requires existing ADMIN rights, so an
-- anonymous user cannot self-grant a membership. Creating the first membership
-- is the job of public.create_workspace().
create policy "memberships_insert_admin"
  on public.workspace_memberships
  for insert
  to authenticated
  with check (
    public.is_workspace_member(workspace_id, 'ADMIN')
    and (role <> 'OWNER' or public.is_workspace_member(workspace_id, 'OWNER'))
  );

create policy "memberships_update_admin"
  on public.workspace_memberships
  for update
  to authenticated
  using (
    public.is_workspace_member(workspace_id, 'ADMIN')
    and (role <> 'OWNER' or public.is_workspace_member(workspace_id, 'OWNER'))
  )
  with check (
    public.is_workspace_member(workspace_id, 'ADMIN')
    and (role <> 'OWNER' or public.is_workspace_member(workspace_id, 'OWNER'))
  );

create policy "memberships_delete_admin"
  on public.workspace_memberships
  for delete
  to authenticated
  using (
    public.is_workspace_member(workspace_id, 'ADMIN')
    and (role <> 'OWNER' or public.is_workspace_member(workspace_id, 'OWNER'))
  );

-- workspace_invitations ------------------------------------------------------
-- Invitees never read this table directly; they go through the SECURITY DEFINER
-- get_invitation()/accept_invitation() functions.

create policy "invitations_select_admin"
  on public.workspace_invitations
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id, 'ADMIN'));

-- Only an OWNER may invite another OWNER.
create policy "invitations_insert_admin"
  on public.workspace_invitations
  for insert
  to authenticated
  with check (
    public.is_workspace_member(workspace_id, 'ADMIN')
    and (role <> 'OWNER' or public.is_workspace_member(workspace_id, 'OWNER'))
    and invited_by = (select auth.uid())
  );

create policy "invitations_update_admin"
  on public.workspace_invitations
  for update
  to authenticated
  using (
    public.is_workspace_member(workspace_id, 'ADMIN')
    and (role <> 'OWNER' or public.is_workspace_member(workspace_id, 'OWNER'))
  )
  with check (
    public.is_workspace_member(workspace_id, 'ADMIN')
    and (role <> 'OWNER' or public.is_workspace_member(workspace_id, 'OWNER'))
  );
