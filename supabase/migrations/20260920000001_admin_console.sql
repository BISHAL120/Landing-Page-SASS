-- Operator suspension state.
--
-- `workspaces.status`, `stores.status` and `profiles.status` already exist and are
-- already enforced (see the companion migration for the two predicates that were
-- missing). What they cannot carry is *why*: the audit log records it, but the
-- audit log is operator-only, and the person seeing a suspended screen needs an
-- explanation.
--
-- So the reason lives beside the status, on the row it explains. Reactivating
-- clears both columns together — a stale reason must never be left explaining a
-- later, unrelated suspension.

alter table public.workspaces
  add column suspended_at timestamptz,
  add column suspended_reason text;

alter table public.workspaces
  add constraint workspaces_suspension_paired
  check (
    (suspended_at is null and suspended_reason is null)
    or (
      status = 'SUSPENDED'
      and suspended_at is not null
      and length(trim(suspended_reason)) between 1 and 500
    )
  );

alter table public.profiles
  add column suspended_at timestamptz,
  add column suspended_reason text;

alter table public.profiles
  add constraint profiles_suspension_paired
  check (
    (suspended_at is null and suspended_reason is null)
    or (
      status = 'SUSPENDED'
      and suspended_at is not null
      and length(trim(suspended_reason)) between 1 and 500
    )
  );

comment on column public.workspaces.suspended_reason is
  'Operator-supplied reason, shown to the workspace''s members while suspended.';
comment on column public.profiles.suspended_reason is
  'Operator-supplied reason, shown to the user while suspended.';

-- ---------------------------------------------------------------------------
-- Audit log index for the operator viewer
-- ---------------------------------------------------------------------------
-- The viewer filters by action prefix and orders by recency. The existing index
-- is on `created_at` alone, which is enough for "everything, newest first" but
-- not for "everything of this kind, newest first".

create index platform_audit_log_action_created_idx
  on public.platform_audit_log (action, created_at desc);
