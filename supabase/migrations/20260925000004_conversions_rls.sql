-- Row Level Security and privileges for conversion tracking.
--
-- The split follows what each table holds.
--
-- `store_conversion_integrations` carries the Conversions API token. It is
-- granted column by column, and the token is not one of the columns - a client
-- read cannot return it even if the query asks for it, which is the write-only
-- guarantee requirement 18.4 asks for. Every write goes through a function.
--
-- `conversion_events` is the platform's record of server-side conversions. It
-- holds no merchant-facing detail and no matching data, and nothing in the
-- product reads it through PostgREST, so it has no client grant at all.
--
-- `conversion_deliveries` is what tells a merchant whether their tracking is
-- working, so a member reads their own store's rows. It is read-only to them;
-- the queue functions are the only writers.

alter table public.store_conversion_integrations enable row level security;
alter table public.conversion_events enable row level security;
alter table public.conversion_deliveries enable row level security;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------

create policy "store_conversion_integrations_select_member"
  on public.store_conversion_integrations
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "store_conversion_integrations_select_admin"
  on public.store_conversion_integrations
  for select
  to authenticated
  using (public.is_platform_admin());

create policy "conversion_deliveries_select_member"
  on public.conversion_deliveries
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "conversion_deliveries_select_admin"
  on public.conversion_deliveries
  for select
  to authenticated
  using (public.is_platform_admin());

-- `conversion_events` deliberately has no policy. With RLS enabled and no
-- policy, every client read returns nothing; the operators' surface reads
-- deliveries, which is where a delivery fault is visible.

-- ---------------------------------------------------------------------------
-- Table privileges
-- ---------------------------------------------------------------------------

revoke all on table public.store_conversion_integrations from anon, authenticated;
revoke all on table public.conversion_events from anon, authenticated;
revoke all on table public.conversion_deliveries from anon, authenticated;

-- The integration row, minus `token_ciphertext`. Enumerated rather than granted
-- wholesale, because a table-level SELECT would include the token and the
-- write-only property would be gone.
grant select (
  id,
  workspace_id,
  store_id,
  provider,
  enabled,
  pixel_id,
  token_hint,
  test_event_code,
  last_verified_at,
  last_verification_status,
  last_verification_error,
  created_at,
  updated_at
) on table public.store_conversion_integrations to authenticated;

grant select on table public.conversion_deliveries to authenticated;

-- No grant at all on conversion_events.

-- The project sets auto_expose_new_tables = false, so service_role does not
-- inherit a blanket grant on tables created after that change.
grant all on table public.store_conversion_integrations to service_role;
grant all on table public.conversion_events to service_role;
grant all on table public.conversion_deliveries to service_role;
