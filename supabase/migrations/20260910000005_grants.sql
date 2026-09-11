-- Explicit privileges.
--
-- RLS filters rows a role can already reach; it does not grant access to the
-- table itself. Supabase's default privileges hand `anon` and `authenticated`
-- ALL on every public table, including DELETE and TRUNCATE, so these are all
-- revoked first and then granted back narrowly.
--
-- The revoke has to come first: a later `grant update (a, b)` would otherwise
-- sit alongside the existing table-wide UPDATE and restrict nothing.
--
-- `anon` gets nothing: every table here requires an authenticated user.

revoke all on table public.profiles from anon, authenticated;
revoke all on table public.workspaces from anon, authenticated;
revoke all on table public.workspace_memberships from anon, authenticated;
revoke all on table public.workspace_invitations from anon, authenticated;

-- `profiles.status` is a platform-controlled field (super-admin suspension) and
-- `email` is owned by auth.users. Table-wide UPDATE would let a user reactivate
-- themselves or desynchronise their email, so update is granted per column.
grant select, insert on table public.profiles to authenticated;
grant update (full_name, avatar_url) on table public.profiles to authenticated;

-- No INSERT: workspaces are only created by public.create_workspace().
grant select, update on table public.workspaces to authenticated;

grant select, insert, update, delete on table public.workspace_memberships
  to authenticated;

grant select, insert, update on table public.workspace_invitations
  to authenticated;

-- Privileged entry points. `public` must be revoked explicitly: PostgreSQL
-- grants EXECUTE to PUBLIC by default, which would expose these to anon.
revoke execute on function public.is_workspace_member(uuid, public.workspace_role) from public, anon;
grant execute on function public.is_workspace_member(uuid, public.workspace_role) to authenticated;

revoke execute on function public.create_workspace(text, text) from public, anon;
grant execute on function public.create_workspace(text, text) to authenticated;

revoke execute on function public.get_invitation(text) from public, anon;
grant execute on function public.get_invitation(text) to authenticated;

revoke execute on function public.accept_invitation(text) from public, anon;
grant execute on function public.accept_invitation(text) to authenticated;

revoke execute on function public.decline_invitation(text) from public, anon;
grant execute on function public.decline_invitation(text) to authenticated;
