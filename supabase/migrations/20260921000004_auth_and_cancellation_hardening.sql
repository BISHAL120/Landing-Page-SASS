-- Hardening for two shipped functions, both corrected replacements rather than
-- edits to migrations that have already run.

-- ---------------------------------------------------------------------------
-- 1. The MFA attempt budget must not be resettable by the client
-- ---------------------------------------------------------------------------
-- `verifyMfa`/`verifyEnrollment` cap guesses with `consume_auth_attempt`, but
-- `clear_auth_attempts` was granted to `authenticated` and took an arbitrary key
-- — so a signed-in attacker could clear their own `mfa:<uid>` budget after every
-- wrong code and defeat the cap entirely. It is only ever called by the server
-- after a *successful* verification, so it becomes service-role only.

create or replace function public.clear_auth_attempts(p_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The key is a name, not a secret, but a length guard keeps a malformed call
  -- from widening the delete.
  if p_key is null or length(p_key) = 0 or length(p_key) > 200 then
    return;
  end if;

  delete from public.auth_attempts where key_hash = p_key;
end;
$$;

revoke execute on function public.clear_auth_attempts(text)
  from public, anon, authenticated;
grant execute on function public.clear_auth_attempts(text) to service_role;

-- ---------------------------------------------------------------------------
-- 2. An effective cancellation blocks access
-- ---------------------------------------------------------------------------
-- `admin_cancel_subscription` records `cancellation_effective_at` and (until the
-- hardening above) left the status alone, so access was governed only by the
-- period + grace window. This makes the recorded cancellation date authoritative
-- the moment it passes, without changing the "cancels at period end" behaviour
-- before then.

create or replace function public.subscription_access_blocked(
  target_workspace_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  blocked boolean;
begin
  perform public.assert_usage_access(target_workspace_id);

  select exists (
    select 1
    from public.subscriptions s
    where s.workspace_id = target_workspace_id
      and (
        s.status in ('SUSPENDED', 'CANCELLED', 'EXPIRED')
        or (
          s.cancellation_effective_at is not null
          and s.cancellation_effective_at <= now()
        )
        or (
          public.workspace_plan_is_paid(target_workspace_id)
          and s.current_period_end + public.subscription_grace_interval() < now()
        )
      )
  ) into blocked;

  return blocked;
end;
$$;

revoke execute on function public.subscription_access_blocked(uuid) from public, anon;
grant execute on function public.subscription_access_blocked(uuid)
  to authenticated, service_role;
