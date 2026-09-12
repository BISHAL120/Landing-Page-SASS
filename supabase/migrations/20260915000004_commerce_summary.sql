-- One aggregate read for the dashboard overview.
--
-- The overview needs order and customer counts for the workspace. Counting them
-- from the client would mean four round trips and, for revenue, pulling every
-- paid order's total into the application to add up - which gets worse the more
-- successful a merchant is. This does it in one call, in the database.
--
-- SECURITY DEFINER because the counts span every store in the workspace and the
-- caller's own RLS view would otherwise be applied per table; the membership
-- check below is what actually authorizes the read, via the same chokepoint
-- every other privileged function uses.

create or replace function public.workspace_commerce_summary(
  target_workspace_id uuid
)
returns table (
  orders_total integer,
  orders_awaiting_payment integer,
  orders_paid integer,
  customers_total integer,
  -- Revenue keyed by currency. A workspace may hold stores in more than one
  -- currency, and adding those together would produce a number that means
  -- nothing, so they are reported separately.
  revenue_by_currency jsonb
)
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  perform public.assert_usage_access(target_workspace_id);

  return query
  select
    (
      select count(*)::integer
      from public.orders o
      where o.workspace_id = target_workspace_id
    ),
    (
      select count(*)::integer
      from public.orders o
      where o.workspace_id = target_workspace_id
        and o.status = 'PENDING_PAYMENT'
    ),
    -- Paid is `paid_at is not null` rather than a list of statuses: an order
    -- that has moved on to PROCESSING, COMPLETED or REFUNDED was still paid,
    -- and a status list would have to be kept in step with the enum forever.
    (
      select count(*)::integer
      from public.orders o
      where o.workspace_id = target_workspace_id
        and o.paid_at is not null
    ),
    (
      select count(*)::integer
      from public.customers c
      where c.workspace_id = target_workspace_id
    ),
    coalesce(
      (
        select jsonb_object_agg(paid.currency, paid.total)
        from (
          select o.currency, sum(o.total_minor)::bigint as total
          from public.orders o
          where o.workspace_id = target_workspace_id
            and o.paid_at is not null
          group by o.currency
        ) paid
      ),
      '{}'::jsonb
    );
end;
$$;

revoke execute on function public.workspace_commerce_summary(uuid)
  from public, anon;
grant execute on function public.workspace_commerce_summary(uuid)
  to authenticated, service_role;
