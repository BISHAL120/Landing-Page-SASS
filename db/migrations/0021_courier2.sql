-- FEAT-COURIER-2: multi-provider courier credentials (Steadfast, Pathao, RedX).
--
-- Pathao's token exchange needs a client id, client secret, merchant username
-- and merchant password; RedX authenticates with a single API access token.
-- The v1 table only had api_key_ciphertext/secret_key_ciphertext, so add the
-- two Pathao fields and make the enabled-credentials constraint provider-aware.
-- Every value is still encrypted by the application (AES-256-GCM bound to
-- workspace + store + provider) before it reaches the database.
--
-- Existing STEADFAST rows keep satisfying the new constraint unchanged.
-- RedX needs no secret key, so secret_key_ciphertext may stay null for it.

alter table public."store_courier_integrations"
  add column if not exists "username_ciphertext" text;

alter table public."store_courier_integrations"
  add column if not exists "password_ciphertext" text;

alter table public."store_courier_integrations"
  drop constraint if exists "store_courier_integrations_enabled_credentials";

alter table public."store_courier_integrations"
  add constraint "store_courier_integrations_enabled_credentials"
  check (
    not "enabled"
    or (
      ("provider" = 'STEADFAST'
        and "api_key_ciphertext" is not null
        and "secret_key_ciphertext" is not null)
      or ("provider" = 'PATHAO'
        and "api_key_ciphertext" is not null
        and "secret_key_ciphertext" is not null
        and "username_ciphertext" is not null
        and "password_ciphertext" is not null)
      or ("provider" = 'REDX'
        and "api_key_ciphertext" is not null)
    )
  );
