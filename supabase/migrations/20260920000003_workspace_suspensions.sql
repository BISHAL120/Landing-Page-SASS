-- Listing a member's suspended workspaces.
--
-- `workspace_access_state()` answers "what is the state of *this* workspace, by
-- slug". The workspace-agnostic entry point (`/dashboard`) has no slug to ask
-- about: a suspended workspace is invisible to its members, so `listWorkspacesForUser`
-- returns nothing and the merchant is sent to onboarding as though they had never
-- created one. This is the missing half — it lists the workspaces a caller belongs
-- to that are suspended, so they can be told instead of guessing.

create or replace function public.workspace_suspensions()
returns table (slug text, suspended_reason text)
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  if (select auth.uid()) is null then
    return;
  end if;

  return query
  select w.slug, w.suspended_reason
  from public.workspaces w
  join public.workspace_memberships m on m.workspace_id = w.id
  where m.user_id = (select auth.uid())
    and m.status = 'ACTIVE'
    and w.status = 'SUSPENDED'
  order by w.suspended_at desc nulls last;
end;
$$;

revoke execute on function public.workspace_suspensions() from public, anon;
grant execute on function public.workspace_suspensions() to authenticated;
