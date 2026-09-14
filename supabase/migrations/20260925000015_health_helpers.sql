-- A health signal for subscription enforcement that only counts paid plans.
--
-- The `subscription_enforcement` probe counted every `ACTIVE`/`TRIALING`
-- subscription past its period end. A free subscription is never renewed, so its
-- `current_period_end` is simply the month it was created in: every free
-- workspace older than a month looked like enforcement that had stopped. The
-- platform would have reported DEGRADED - and opened an alert - permanently,
-- on a working system.
--
-- Enforcement legitimately skips those workspaces, so the count has to skip them
-- too. `workspace_plan_is_paid` is the same predicate the enforcement sweep
-- itself uses, which is what keeps the signal honest.
--
-- A function rather than a filtered read because the predicate is a function,
-- which PostgREST cannot express in a filter.

create or replace function public.count_lapsed_paid_subscriptions(
  p_grace interval default interval '1 day'
)
returns integer
language sql
security definer
set search_path = ''
stable
as $$
  select count(*)::integer
  from public.subscriptions s
  where s.status in ('ACTIVE', 'TRIALING')
    and s.current_period_end < now() - p_grace
    and public.workspace_plan_is_paid(s.workspace_id);
$$;

revoke execute on function public.count_lapsed_paid_subscriptions(interval)
  from public, anon, authenticated;
grant execute on function public.count_lapsed_paid_subscriptions(interval)
  to service_role;
