-- Two hardening fixes to the entitlement surface.
--
-- Neither closes a currently-reachable hole; both remove a way the design could
-- be broken by a future change, which is the point of defence in depth.

-- ---------------------------------------------------------------------------
-- 1. Distinguish "no user" from "the service role"
-- ---------------------------------------------------------------------------
--
-- `assert_usage_access` allowed any caller without an auth.uid() through. It
-- meant to allow the service role, which the public storefront uses, but an
-- anonymous request also has no auth.uid(). Today the guard is safe only
-- because anon holds no EXECUTE grant on the functions that call it.
--
-- That is a thin thread: a future grant, or a new caller added to the `anon`
-- grant list, would silently open every entitlement function to unauthenticated
-- reads.
--
-- The check below rejects `anon` by name rather than requiring an exact
-- `service_role` match. That is deliberately the more conservative shape: it
-- cannot break the service-role path if a future key format reports its role
-- differently, while still closing the anonymous case outright.
create or replace function public.assert_usage_access(target_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  caller_role text := (select auth.role());
begin
  -- Unauthenticated callers are never trusted, whatever grants exist.
  if caller_role = 'anon' then
    raise exception 'Not authorized for this workspace' using errcode = '42501';
  end if;

  -- A signed-in user must be an active member of the workspace. A null
  -- auth.uid() here means the service role, which is trusted server-side code
  -- holding a key that never reaches a browser.
  if (select auth.uid()) is not null
     and not public.is_workspace_member(target_workspace_id, 'STAFF') then
    raise exception 'Not authorized for this workspace' using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Slug availability is not a public endpoint
-- ---------------------------------------------------------------------------
--
-- It was granted to `anon` on the assumption that the signup form needed it
-- before an account existed. It does not: workspace creation happens on
-- /onboarding, which is behind requireUser(). Leaving it public meant anyone
-- could enumerate which workspace slugs are taken, and therefore which
-- workspaces exist.
revoke execute on function public.workspace_slug_available(text) from anon;
