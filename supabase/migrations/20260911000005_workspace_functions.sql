-- Workspace read models that need privileges a plain query cannot have.

-- The member list for a workspace.
--
-- `profiles` is readable only by its owner (see the profiles_select_own policy
-- in migration 0004), which is correct for personal data but means a members
-- screen cannot join to it. Rather than widening that policy across every
-- workspace, this function exposes exactly the columns a team list needs, and
-- only to somebody who is already a member of the workspace in question.
create or replace function public.list_workspace_members(target_workspace_id uuid)
returns table (
  user_id uuid,
  email text,
  full_name text,
  role public.workspace_role,
  status public.membership_status,
  joined_at timestamptz
)
language sql
security definer
set search_path = ''
stable
as $$
  select
    m.user_id,
    p.email,
    p.full_name,
    m.role,
    m.status,
    m.created_at
  from public.workspace_memberships m
  join public.profiles p on p.id = m.user_id
  where m.workspace_id = target_workspace_id
    -- The guard is in the query rather than a separate statement so a
    -- non-member gets zero rows instead of a partial evaluation.
    and public.is_workspace_member(target_workspace_id, 'STAFF')
  order by
    case m.role
      when 'OWNER' then 1
      when 'ADMIN' then 2
      else 3
    end,
    m.created_at;
$$;

revoke execute on function public.list_workspace_members(uuid) from public, anon;
grant execute on function public.list_workspace_members(uuid) to authenticated;
