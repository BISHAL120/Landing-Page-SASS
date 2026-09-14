-- Row Level Security and privileges for the custom-domain lifecycle.
--
-- `domains` was writable by an ADMIN through PostgREST. The lifecycle now has
-- rules that a direct write would skip - a plan check on adding, an ownership
-- check before activation, exactly one canonical hostname, and a recorded
-- provider request - so the write grants are withdrawn and every change goes
-- through a function. Reads stay as they were.
--
-- `domain_operations` is the deferred provider ledger: read-only to a member and
-- an operator, written only by the lifecycle functions and the worker.

alter table public.domain_operations enable row level security;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------

create policy "domains_select_admin"
  on public.domains
  for select
  to authenticated
  using (public.is_platform_admin());

create policy "domain_operations_select_member"
  on public.domain_operations
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "domain_operations_select_admin"
  on public.domain_operations
  for select
  to authenticated
  using (public.is_platform_admin());

-- ---------------------------------------------------------------------------
-- Table privileges
-- ---------------------------------------------------------------------------

-- No INSERT, UPDATE or DELETE on domains for a client: `add_custom_domain`,
-- `record_custom_domain_check`, `set_canonical_domain` and `remove_custom_domain`
-- are the only writers, and each enforces a rule a raw write would not.
revoke insert, update, delete on table public.domains from authenticated;

revoke all on table public.domain_operations from anon, authenticated;

grant select on table public.domain_operations to authenticated;

-- The project sets auto_expose_new_tables = false, so service_role does not
-- inherit a blanket grant on tables created after that change.
grant all on table public.domain_operations to service_role;
grant all on table public.domains to service_role;
