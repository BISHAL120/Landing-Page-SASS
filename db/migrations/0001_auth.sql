-- Application-owned authentication core.
--
-- Supabase Auth is being removed in favour of credentials, sessions, tokens and
-- TOTP factors that live in the shared Neon control-plane database. None of
-- these tables use Supabase's auth schema, roles or extensions: ids come from
-- gen_random_uuid() (built into PostgreSQL 13+ core) and email uniqueness is an
-- expression index on lower(email), which also avoids requiring citext.
--
-- Row Level Security here is defence in depth, not the primary authorization
-- boundary. The application checks ownership and permissions before it issues a
-- query; these policies make sure a context that slips through cannot read or
-- mutate another account's rows. Claims come from lib/db/tenant.ts, which sets
-- app.actor, app.user_id and app.workspace_id per transaction with SET LOCAL.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.auth_users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text not null,
  email_verified_at timestamptz,
  is_platform_admin boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint auth_users_email_not_blank check (length(btrim(email)) > 0),
  constraint auth_users_password_hash_not_blank check (length(password_hash) > 0)
);

-- Emails are compared case-insensitively everywhere in the product. An index
-- on lower(email) gives that without citext, which Neon does not guarantee.
create unique index auth_users_email_lower_key
  on public.auth_users (lower(email));

create table public.auth_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.auth_users (id) on delete cascade,
  -- Only the sha256 hash of the opaque session token is stored. A leaked table
  -- dump therefore cannot be replayed as a live session.
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  -- A password check for an account with a verified authenticator produces a
  -- partial session: it may complete the TOTP challenge but must never
  -- authenticate API access on its own. The flag makes that state explicit
  -- instead of overloading revocation or expiry.
  pending_totp boolean not null default false,
  user_agent text,
  ip inet
);

create index auth_sessions_user_id_idx
  on public.auth_sessions (user_id);
create index auth_sessions_expires_at_idx
  on public.auth_sessions (expires_at);

create table public.auth_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.auth_users (id) on delete cascade,
  purpose text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),

  constraint auth_tokens_purpose_check
    check (purpose in ('email_verify', 'password_reset'))
);

create index auth_tokens_user_id_purpose_idx
  on public.auth_tokens (user_id, purpose);

create table public.auth_totp_factors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.auth_users (id) on delete cascade,
  -- Ciphertext from lib/auth/secret-box.ts (AES-256-GCM, versioned format). The
  -- key is an application secret, so a database dump alone does not expose the
  -- shared authenticator secret.
  secret_encrypted text not null,
  verified_at timestamptz,
  -- Highest RFC 6238 time step already accepted. Without this a code remains
  -- replayable for the length of its ±1 step window.
  last_used_step bigint,
  created_at timestamptz not null default now()
);

create index auth_totp_factors_user_id_idx
  on public.auth_totp_factors (user_id);

create table public.auth_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.auth_users (id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index auth_recovery_codes_user_id_idx
  on public.auth_recovery_codes (user_id);
create unique index auth_recovery_codes_user_hash_key
  on public.auth_recovery_codes (user_id, code_hash);

create table public.auth_login_attempts (
  id uuid primary key default gen_random_uuid(),
  email_lower text not null,
  ip inet,
  success boolean not null default false,
  created_at timestamptz not null default now()
);

create index auth_login_attempts_email_created_idx
  on public.auth_login_attempts (email_lower, created_at desc);
create index auth_login_attempts_ip_created_idx
  on public.auth_login_attempts (ip, created_at desc);

-- ---------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------

create or replace function public.auth_users_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger auth_users_set_updated_at
  before update on public.auth_users
  for each row
  execute function public.auth_users_set_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
-- Policies branch on the same transaction-local claims lib/db/tenant.ts sets.
-- A service context (payment jobs, auth flows, maintenance) has full access to
-- the auth tables. A user context can read only its own rows.
--
-- User contexts deliberately get SELECT only, not write. Everything that
-- changes a credential, session, token or factor is supposed to run through
-- the service context after application-layer checks; granting a user context
-- UPDATE on auth_users would let a direct query set is_platform_admin.
--
-- FORCE ROW LEVEL SECURITY matters on Neon because the application connection
-- role owns these tables: without it, PostgreSQL exempts the owner and the
-- policies below would be decorative.

alter table public.auth_users enable row level security;
alter table public.auth_sessions enable row level security;
alter table public.auth_tokens enable row level security;
alter table public.auth_totp_factors enable row level security;
alter table public.auth_recovery_codes enable row level security;
alter table public.auth_login_attempts enable row level security;

alter table public.auth_users force row level security;
alter table public.auth_sessions force row level security;
alter table public.auth_tokens force row level security;
alter table public.auth_totp_factors force row level security;
alter table public.auth_recovery_codes force row level security;
alter table public.auth_login_attempts force row level security;

-- Service actor: full access on every auth table.
create policy auth_users_service_all on public.auth_users
  for all
  using (current_setting('app.actor', true) = 'service')
  with check (current_setting('app.actor', true) = 'service');

create policy auth_sessions_service_all on public.auth_sessions
  for all
  using (current_setting('app.actor', true) = 'service')
  with check (current_setting('app.actor', true) = 'service');

create policy auth_tokens_service_all on public.auth_tokens
  for all
  using (current_setting('app.actor', true) = 'service')
  with check (current_setting('app.actor', true) = 'service');

create policy auth_totp_factors_service_all on public.auth_totp_factors
  for all
  using (current_setting('app.actor', true) = 'service')
  with check (current_setting('app.actor', true) = 'service');

create policy auth_recovery_codes_service_all on public.auth_recovery_codes
  for all
  using (current_setting('app.actor', true) = 'service')
  with check (current_setting('app.actor', true) = 'service');

create policy auth_login_attempts_service_all on public.auth_login_attempts
  for all
  using (current_setting('app.actor', true) = 'service')
  with check (current_setting('app.actor', true) = 'service');

-- User actor: read only the caller's own rows. nullif(..., '') prevents an
-- unset user claim from matching an empty string and accidentally granting
-- access.
create policy auth_users_user_select on public.auth_users
  for select
  using (
    current_setting('app.actor', true) = 'user'
    and id::text = nullif(current_setting('app.user_id', true), '')
  );

create policy auth_sessions_user_select on public.auth_sessions
  for select
  using (
    current_setting('app.actor', true) = 'user'
    and user_id::text = nullif(current_setting('app.user_id', true), '')
  );

create policy auth_tokens_user_select on public.auth_tokens
  for select
  using (
    current_setting('app.actor', true) = 'user'
    and user_id::text = nullif(current_setting('app.user_id', true), '')
  );

create policy auth_totp_factors_user_select on public.auth_totp_factors
  for select
  using (
    current_setting('app.actor', true) = 'user'
    and user_id::text = nullif(current_setting('app.user_id', true), '')
  );

create policy auth_recovery_codes_user_select on public.auth_recovery_codes
  for select
  using (
    current_setting('app.actor', true) = 'user'
    and user_id::text = nullif(current_setting('app.user_id', true), '')
  );

-- auth_login_attempts has no user_id column: attempts are keyed by email and
-- IP, not ownership, so there is no "own rows" policy. Only the service actor
-- may read or write them.
