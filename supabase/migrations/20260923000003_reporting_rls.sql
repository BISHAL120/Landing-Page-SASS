-- Row Level Security and privileges for the reporting tables.
--
-- The split follows who the data is for.
--
-- The daily projections are merchant-facing: a member of the workspace can read
-- their own store's and workspace's aggregates, and nobody else's. There is no
-- INSERT, UPDATE or DELETE grant anywhere - every write comes from
-- `rebuild_report_daily`, which recomputes from source, so a client that could
-- write a row could invent a revenue figure.
--
-- The raw events are not merchant-facing at all. They hold a visitor key per
-- event, and a merchant should never receive one, not even their own: a key that
-- reaches a browser is a key that can be joined back to something. The surfaces
-- that need traffic read `get_store_traffic`, which aggregates inside the
-- database and returns counts only. So `storefront_events` has no client grant,
-- exactly like `payment_events` and `tenant_outbox_events`.
--
-- The provider projection is platform reporting, not tenant data: it is written
-- per provider per day and carries no workspace, store or customer at all.

alter table public.storefront_events enable row level security;
alter table public.report_store_daily enable row level security;
alter table public.report_workspace_daily enable row level security;
alter table public.report_payment_provider_daily enable row level security;
alter table public.report_checkpoints enable row level security;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------

-- A member reads their own store's day. `is_workspace_member` is the same
-- predicate every other tenant table uses, so membership and suspension are
-- enforced here without this file having to know about either.
create policy "report_store_daily_select_member"
  on public.report_store_daily
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "report_workspace_daily_select_member"
  on public.report_workspace_daily
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- No policy on storefront_events, report_payment_provider_daily or
-- report_checkpoints. With RLS enabled and no policy, every client read returns
-- nothing, which is the intent rather than an omission.

-- ---------------------------------------------------------------------------
-- Table privileges
-- ---------------------------------------------------------------------------

revoke all on table public.storefront_events from anon, authenticated;
revoke all on table public.report_store_daily from anon, authenticated;
revoke all on table public.report_workspace_daily from anon, authenticated;
revoke all on table public.report_payment_provider_daily from anon, authenticated;
revoke all on table public.report_checkpoints from anon, authenticated;

grant select on table public.report_store_daily to authenticated;
grant select on table public.report_workspace_daily to authenticated;

-- No grant at all on storefront_events, report_payment_provider_daily or
-- report_checkpoints.

-- The project sets auto_expose_new_tables = false, so service_role does not
-- inherit a blanket grant on tables created after that change.
grant all on table public.storefront_events to service_role;
grant all on table public.report_store_daily to service_role;
grant all on table public.report_workspace_daily to service_role;
grant all on table public.report_payment_provider_daily to service_role;
grant all on table public.report_checkpoints to service_role;

-- ---------------------------------------------------------------------------
-- Consent settings
-- ---------------------------------------------------------------------------
-- `store_settings.analytics_consent_mode` is read by the collector and, for now,
-- written by nobody: switching a store to REQUIRED without a consent banner on
-- its storefront would silently stop its analytics, so the switch arrives with
-- the banner rather than before it. The column's default and the read are in
-- place so that is a UI change and not a migration.
