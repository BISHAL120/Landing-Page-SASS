-- Signup collects a Bangladeshi mobile number (+880, normalised in app code
-- via lib/locale/bd). Nullable so existing profiles and invited users who
-- never went through signup stay valid; format enforced when present.
alter table public.profiles
  add column if not exists phone text;

alter table public.profiles
  drop constraint if exists profiles_phone_bd_format;

alter table public.profiles
  add constraint profiles_phone_bd_format
  check (phone is null or phone ~ '^\+8801[3-9][0-9]{8}$');
