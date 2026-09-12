-- A platform operator, and the record of what they did.
--
-- Nothing in the schema could express this. `profiles.status` is a suspension
-- flag - it says whether somebody may use the product, not whether they run it -
-- and workspace roles (OWNER/ADMIN/STAFF) are scoped to a tenant by construction.
-- "super-admin" appeared in this codebase only in comments until now.
--
-- Deliberately a table rather than an email allowlist in an environment
-- variable: a variable that silently grants platform-wide power is a worse thing
-- to own than a command somebody has to run, and a table records who granted it
-- and when.

create table public.platform_admins (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  -- Denormalised so the panel can list admins without reading auth.users, which
  -- is not exposed through PostgREST.
  email text not null,
  note text,
  granted_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

/**
 * Is the caller a platform operator?
 *
 * The single chokepoint every admin function and every admin policy calls, so
 * there is one answer to the question rather than one per call site.
 */
create or replace function public.is_platform_admin()
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1
    from public.platform_admins a
    where a.user_id = (select auth.uid())
      and a.revoked_at is null
  );
$$;

/**
 * What an operator did.
 *
 * Append-only, by trigger rather than by convention. An audit log that can be
 * edited is a log of what somebody was willing to leave behind, and the whole
 * point of recording a price change is that it cannot be quietly removed.
 */
create table public.platform_audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles (id) on delete set null,
  -- Denormalised for the same reason the admins table keeps it: an entry has to
  -- stay readable after the account is gone.
  actor_email text,
  action text not null,
  target_type text,
  target_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),

  constraint platform_audit_log_action_required check (length(trim(action)) > 0)
);

create index platform_audit_log_created_idx
  on public.platform_audit_log (created_at desc);

create or replace function public.platform_audit_log_is_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'The platform audit log is append-only'
    using errcode = '42501';
end;
$$;

create trigger platform_audit_log_no_update
  before update or delete on public.platform_audit_log
  for each row
  execute function public.platform_audit_log_is_append_only();

alter table public.platform_admins enable row level security;
alter table public.platform_audit_log enable row level security;

-- An operator can see who the other operators are and what has been done.
-- Nobody can write either table through the API: the admins table is seeded by
-- `pnpm admin:grant` and the log is written by the guarded functions below, both
-- of which run as the service role.
create policy "platform_admins_select_admin"
  on public.platform_admins for select to authenticated
  using (public.is_platform_admin());

create policy "platform_audit_log_select_admin"
  on public.platform_audit_log for select to authenticated
  using (public.is_platform_admin());

revoke all on table public.platform_admins from anon, authenticated;
grant select on table public.platform_admins to authenticated;
grant all on table public.platform_admins to service_role;

revoke all on table public.platform_audit_log from anon, authenticated;
grant select on table public.platform_audit_log to authenticated;

-- `select` as well as `insert`: the operator panel reads this table, and it reads
-- it as the service role. Granting only the write left the log writeable and
-- unreadable, which is a strange thing for a log to be.
grant select, insert on table public.platform_audit_log to service_role;

revoke execute on function public.is_platform_admin() from public, anon;
grant execute on function public.is_platform_admin() to authenticated, service_role;
