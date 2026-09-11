-- Profiles mirror auth.users into the public schema so application tables can
-- reference people with plain foreign keys.
--
-- Supabase owns credentials, email verification and MFA, so those columns stay
-- in auth.users and are deliberately not duplicated here.

create type public.profile_status as enum ('ACTIVE', 'SUSPENDED');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  avatar_url text,
  status public.profile_status not null default 'ACTIVE',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Emails are compared case-insensitively everywhere in the product.
create unique index profiles_email_lower_key on public.profiles (lower(email));

-- Shared trigger function: keeps updated_at honest without relying on
-- application code to set it on every write.
--
-- search_path is pinned for consistency with the other functions here; a
-- SECURITY DEFINER sibling with a mutable search_path is the real hazard.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row
  execute function public.set_updated_at();

-- Creates the profile row when a user signs up.
--
-- SECURITY DEFINER is required: the trigger fires as the `supabase_auth_admin`
-- role, which has no privileges on public.profiles.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    new.email,
    nullif(new.raw_user_meta_data ->> 'full_name', '')
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.handle_new_user();
