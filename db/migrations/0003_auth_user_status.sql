-- Account suspension state on the control-plane auth user.
--
-- Phase B1's auth_users carried identity and credentials but no status, while
-- the application's suspended-account screen already has to answer "is this
-- account suspended?" from the control-plane. This is additive: existing rows
-- default to ACTIVE, and the paired suspension columns mirror the profile
-- shape so a reason is never left explaining a later, unrelated suspension.

alter table public.auth_users
  add column status text not null default 'ACTIVE',
  add column suspended_at timestamptz,
  add column suspended_reason text;

alter table public.auth_users
  add constraint auth_users_status_check
  check (status in ('ACTIVE', 'SUSPENDED'));

alter table public.auth_users
  add constraint auth_users_suspension_paired
  check (
    (suspended_at is null and suspended_reason is null)
    or (
      status = 'SUSPENDED'
      and suspended_at is not null
      and length(trim(suspended_reason)) between 1 and 500
    )
  );

comment on column public.auth_users.status is
  'Platform-controlled account status; SUSPENDED is enforced by the session layer.';
comment on column public.auth_users.suspended_reason is
  'Operator-supplied reason, shown to the user while suspended.';
