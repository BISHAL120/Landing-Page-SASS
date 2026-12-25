# Deploying

Bikry runs as a Next.js standalone Node server on a VPS, with **Neon
PostgreSQL** as the only database and **Cloudflare** in front for DNS, CDN/WAF,
R2 media, Queues and Cloudflare for SaaS custom hostnames.

```
Cloudflare (DNS/CDN/WAF, TLS client side)
        │  apex / www / *.bikry.store
        ▼
Caddy (TLS origin cert) ──► Next.js standalone app (0.0.0.0:3000) ──► Neon
                                  │  ▲
                    maintenance-cron ┘  └─ events-consumer Worker (optional)
                                  │
                                  ├── R2 (S3 API on VPS / binding on Worker)
                                  └── Resend, Cloudflare API, payment providers
```

`DEPLOYING.md` is the one-time setup and release procedure. Incident runbooks
are in `RUNBOOKS.md`; Cloudflare DNS/cache/R2/Queues details are in
`docs/cloudflare-setup.md`.

## Bangladesh launch notes

Bikry is Bangladesh-only for now (Sir, 2026-12-24):

- **Region proximity.** Put the VPS and Neon project as close to Dhaka as
  practical. Neon's closest region is Singapore (`aws-ap-southeast-1`); confirm
  the current list and final region in the Neon console at project creation.
  Cloudflare's edge sits in front, so static assets and cached storefront HTML
  are served from the nearest PoP.
- **Currency.** Launch is BDT-only (`lib/stores/schema.ts`, `lib/locale/bd.ts`).
  Billing and checkout reject non-BDT rows before a provider session opens; a
  new currency is a one-line change in `SUPPORTED_CURRENCIES` plus plan price
  rows.
- **Payments.** UddoktaPay is the default provider (bKash, Nagad, Rocket, bank);
  SSLCommerz covers cards, bank and mobile banking. Both collect BDT only.
- **Locale/UI.** Dates render in `Asia/Dhaka` (`lib/format.ts`); prices use
  `en-BD` with ৳. UI stays English for now.
- **Delivery.** Steadfast courier booking (BD only) with per-store encrypted
  credentials; the v1 API shape and label are UNVERIFIED live. Pathao/RedX are
  interface stubs only. No non-BD shipping zones yet.
- **Delivery / COD.** Cash on delivery is available per store with
  inside/outside-Dhaka delivery charges, an optional free-delivery threshold,
  and an optional advance rule (none, delivery-charge, fixed or percent) with
  the merchant's bKash/Nagad numbers. There is no courier integration or
  non-BD shipping zone yet; offers, courier and order-operations env/ops are
  pending merge.
- **Delivery.** Steadfast, Pathao and RedX courier booking (BD only) with
  per-store encrypted credentials per provider; all three API shapes and labels
  are UNVERIFIED live (mocked HTTP tests only). No non-BD shipping zones yet.

## Prerequisites

- A VPS with Docker Engine + Compose v2, ports 80 and 443 open to Cloudflare.
- A Neon account and a Cloudflare account managing `bikry.store`.
- Node.js 22.9+ and pnpm 10.20 locally (only for `pnpm` scripts, not on the
  VPS runtime).
- No local Postgres: the compose file intentionally has no database service.

## 1. Neon project

1. Create a Neon project in `aws-ap-southeast-1` (Singapore), Postgres 14+,
   database `neondb`.
2. Copy both connection strings from **Connect**:
   - **Pooled** (host contains `-pooler`) → `DATABASE_URL` for the app.
   - **Direct** (no `-pooler`) → `DATABASE_URL_UNPOOLED` for migrations and
     admin scripts. Never point the app at the direct connection, and never
     run migrations over the pooler.
3. Record `NEON_API_KEY` (Account settings → API keys) and `NEON_ORG_ID` if
   premium isolated-tenant provisioning is enabled. `NEON_REGION` defaults to
   `aws-ap-southeast-1`; `NEON_PROJECT_LIMIT` guards the plan's project cap
   (default 100; set 1000 on Scale).

### Runtime role (non-owner, no RLS bypass)

Migrations run as the Neon owner (`neondb_owner`). Baseline tables have RLS
**enabled without FORCE** (SECURITY DEFINER RPCs rely on owner bypass), so the
app must connect as a separate non-owner role or RLS never binds the connection.
Run this once as the owner on `neondb` (substitute a strong password):

```sql
create role app_runtime login password '<strong-password>'
  nosuperuser nobypassrls nocreatedb nocreaterole;

grant connect on database neondb to app_runtime;
grant usage on schema public to app_runtime;
grant select, insert, update, delete on all tables in schema public to app_runtime;
grant usage, select on all sequences in schema public to app_runtime;
grant execute on all functions in schema public to app_runtime;

alter default privileges in schema public
  grant select, insert, update, delete on tables to app_runtime;
alter default privileges in schema public
  grant usage, select on sequences to app_runtime;
alter default privileges in schema public
  grant execute on functions to app_runtime;
```

Build the app's pooled `DATABASE_URL` with `app_runtime` (not the owner). Verify
the deployed connection:

```sql
select current_user, rolsuper, rolbypassrls
from pg_roles where rolname = current_user;
-- app_runtime | false | false
```

## 2. Migrations

Migrations are `db/migrations/NNNN_*.sql`, applied in filename order over
`DATABASE_URL_UNPOOLED` with a sha256 checksum per file:

```bash
pnpm db:migrate:neon -- --dry-run   # list pending files
pnpm db:migrate:neon                # apply in one transaction per file
```

- `0001_auth.sql` → `0002_baseline.sql` → `0003_auth_user_status.sql` →
  `0004_tenant_databases.sql` → `0005_usage_bigint.sql` →
  `0006_isolation_hardening.sql` → `0010_cod.sql`.
- `0006_isolation_hardening.sql` restores the runtime privilege boundaries from
  the transaction-local `app.actor` claim; `0010_cod.sql` adds per-store COD
  settings, COD order fields (`PENDING_CONFIRMATION`, delivery/advance/due),
  `create_cod_order`, `verify_cod_advance` and COD-aware fulfilment.
- `0002_baseline.sql` is **generated** by `scripts/build-baseline.ts` from
  `supabase/migrations/`; never hand-edit it. Regeneration pattern:

  ```bash
  pnpm db:baseline:build     # regenerate 0002_baseline.sql from the source
  pnpm db:tenant:build       # regenerate the premium tenant business schema
  pnpm check:schema          # static source/baseline reconciliation
  pnpm check:schema:apply    # PGlite replay (WASM Postgres, not Neon)
  ```

- Phase E1 regenerated the baseline with the bigint usage fix (also in
  `0005_usage_bigint.sql` for databases that applied the pre-fix baseline).
  Changing any applied file makes the runner refuse on checksum mismatch: no
  production Neon database has been migrated yet; recreate an older local
  database or add a new migration instead. `0005` is idempotent on the
  regenerated baseline.
- Extension audit: no extensions are needed (`gen_random_uuid()` is built into
  Postgres 13+). See `db/migrations/README.md`.

## 3. VPS setup

```bash
# Docker Engine + Compose plugin (Ubuntu/Debian)
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER"   # re-login

git clone <repo> /srv/bikry && cd /srv/bikry

# 1. Origin certificate (see docs/cloudflare-setup.md)
mkdir -p deploy/certs
#   place Cloudflare Origin CA cert/key at deploy/certs/origin.pem + origin.key
#   (git-ignored). The Caddyfile uses these files.

# 2. Environment
cp .env.example .env
$EDITOR .env      # fill every required value; never commit this file
chmod 600 .env

# 3. Replace the placeholder domain in deploy/Caddyfile if not bikry.store

# 4. Build and start (does NOT run migrations)
docker compose build
docker compose up -d
docker compose logs -f app
```

- **Services.** `app` (Next standalone, non-root `nextjs`, internal port 3000),
  `maintenance-cron` (calls `POST /api/v1/internal/maintenance` every 300s over
  the private network), and `caddy` (TLS termination + reverse proxy).
- **No local Postgres.** Neon is external; `docker compose` has no database
  service and no port for one.
- **Bind address.** The standalone server binds `HOSTNAME=0.0.0.0` and
  `PORT=3000` (set in the image and compose).
- **Secrets.** Compose uses `env_file: .env`; no secret is ever written in
  `Dockerfile` or `docker-compose.yml`. `deploy/certs` is git-ignored.
- **Healthcheck.** `scripts/healthcheck.mjs` calls
  `GET /api/v1/internal/health` on `127.0.0.1:$PORT` with
  `Authorization: Bearer $MAINTENANCE_SECRET`. A missing secret or non-200
  (including 503 UNHEALTHY) marks the container unhealthy.
- **Graceful shutdown.** Next.js drains in-flight requests and `after()`
  callbacks on SIGTERM; `lib/deploy/shutdown.ts` (registered by
  `instrumentation.ts`) closes tenant and shared pg pools after
  `SHUTDOWN_DRAIN_MS` (default 10s). Compose allows `stop_grace_period: 30s`
  and `init: true` forwards signals cleanly.
- **Logs.** Structured JSON goes to stdout/stderr (`lib/observability/log.ts`
  and the scripts); use `docker compose logs -f app` and ship stdout to your
  collector. No log files are written inside the container.

### Build-time public values

`NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_MEDIA_BASE_URL` are inlined into the
client bundle; the Docker build accepts them as build args (compose reads them
from the shell/`.env`):

```bash
docker compose build \
  --build-arg NEXT_PUBLIC_SITE_URL=https://bikry.store \
  --build-arg NEXT_PUBLIC_MEDIA_BASE_URL=https://media.bikry.store
```

Rebuild when either value changes. Server-side code reads the same variables at
runtime from `.env`.

### Running the production bundle without Docker

```bash
pnpm install --frozen-lockfile
pnpm build
HOSTNAME=0.0.0.0 PORT=3000 node .next/standalone/server.js
```

Copy `.next/static` and `public` into `.next/standalone` if serving that
directory directly.

## 4. Environment variables

Every name below is validated by `pnpm check:config` (required = error,
recommended = warning) and documented in `.env.example`. Never commit real
values.

| Name | Secret? | Where from / notes |
| --- | --- | --- |
| `NODE_ENV` | no | `production` in Docker (compose sets it); `development` locally |
| `HOSTNAME` / `PORT` | no | `0.0.0.0` / `3000` (compose) |
| `SHUTDOWN_DRAIN_MS` | no | Default `10000`; pool cleanup delay on SIGTERM/SIGINT |
| `DATABASE_URL` | yes | Neon **pooled** connection, role `app_runtime` |
| `DATABASE_URL_UNPOOLED` | yes | Neon direct connection, owner role (migrations/admin) |
| `NEON_REGION` | no | Default `aws-ap-southeast-1` |
| `NEON_PROJECT_LIMIT` | no | Default 100 (Free/Launch) or 1000 (Scale) |
| `NEON_API_KEY` | yes | Neon API key (premium tenant provisioning) |
| `NEON_ORG_ID` | no | Neon organisation id (optional) |
| `TENANT_DB_ENCRYPTION_KEY` | yes | 32-byte base64/hex (`openssl rand -base64 32`); encrypts tenant DB URIs |
| `PREMIUM_TENANT_PLAN_KEYS` | no | Default `PREMIUM` |
| `TENANT_DB_RETENTION_DAYS` / `TENANT_DB_PURGE_GRACE_DAYS` | no | Defaults 30 / 7 |
| `AUTH_SESSION_TTL_DAYS` | no | Default 7 |
| `AUTH_TOTP_ENCRYPTION_KEY` | yes | 32-byte base64/hex; encrypts TOTP secrets |
| `NEXT_PUBLIC_SITE_URL` | no | Public origin, e.g. `https://bikry.store`; used in auth/payment links |
| `NEXT_PUBLIC_MEDIA_BASE_URL` | no | e.g. `https://media.bikry.store` (R2 custom domain) or `https://bikry.store/api/v1/media` |
| `NEXT_PUBLIC_PLATFORM_DOMAIN` | no | Default `bikry.store` |
| `DOMAIN_CNAME_TARGET` | no | Default `cname.bikry.store` |
| `STORE_CANONICAL_REDIRECTS` | no | Unset = redirect non-canonical hosts; `off` disables |
| `ANALYTICS_HASH_SECRET` | yes | `openssl rand -hex 32`; falls back to `DATABASE_URL` if unset |
| `CONVERSION_TOKEN_KEY` | yes | 32-byte base64/hex; encrypts Meta CAPI tokens |
| `COURIER_ENCRYPTION_KEY` | recommended | 32-byte base64/hex; encrypts per-store courier credentials for Steadfast, Pathao and RedX (required to save courier keys) |
| `COURIER_WEBHOOK_SECRET` | recommended | `openssl rand -hex 32`; guards `/api/v1/webhooks/courier/{provider}` (unset closes the receiver) |
| `STEADFAST_API_BASE_URL` | no | Optional override; default `https://portal.packzy.com/api/v1` (UNVERIFIED live) |
| `PATHAO_API_BASE_URL` | no | Optional override; default `https://api-hermes.pathao.com` (UNVERIFIED live) |
| `REDX_API_BASE_URL` | no | Optional override; default `https://openapi.redx.com.bd` (UNVERIFIED live) |
| `ALERT_WEBHOOK_URL` | no | Optional JSON `{text}` webhook for alert transitions |
| `MAINTENANCE_SECRET` | yes | `openssl rand -hex 32`; guards health/maintenance/consumer callback |
| `CLOUDFLARE_API_TOKEN` | yes | API token scoped SSL/Certificates Edit + Cloudflare for SaaS |
| `CLOUDFLARE_ZONE_ID` | no | Zone id from Cloudflare overview |
| `R2_ACCOUNT_ID` | no | Cloudflare account id (R2 S3 endpoint `<account>.r2.cloudflarestorage.com`) |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | yes | R2 API token with Object Read & Write for `bikry-media` |
| `R2_BUCKET_NAME` | no | Default `bikry-media` (matches `wrangler.jsonc` `MEDIA_BUCKET`) |
| `BIKRY_APP_URL` | no | Set as a var in `workers/events-consumer/wrangler.jsonc`, not on the VPS |
| `UDDOKTAPAY_BASE_URL` | no | Merchant's own UddoktaPay installation origin |
| `UDDOKTAPAY_API_KEY` | yes | UddoktaPay panel API key |
| `SSLCOMMERZ_STORE_ID` | yes | SSLCommerz merchant panel store id |
| `SSLCOMMERZ_STORE_PASSWORD` | yes | SSLCommerz merchant panel store password |
| `SSLCOMMERZ_SANDBOX` | no | `false` for live; anything else (default `true`) stays sandbox |
| `RESEND_API_KEY` | yes | Resend API key |
| `EMAIL_SENDER` | no | Verified From address, e.g. `no-reply@bikry.store` |
| `EMAIL_SENDER_NAME` | no | Default `Bikry` |
| `MAINTENANCE_TARGET_URL` / `MAINTENANCE_INTERVAL_SECONDS` | no | Cron container; default `http://app:3000` / `300` |

COD (delivery charges, advance rule, bKash/Nagad numbers) is configured per
store in `store_settings` and has no environment variables. Offers, courier and
order-operations env/ops are pending merge; add them to `.env.example`,
`pnpm check:config` and this table when those changes land.

## 5. Cloudflare

> **Owner decision pending (keep-or-drop):** the app runs on the VPS with
> Neon; Cloudflare currently provides DNS/CDN/WAF shield, R2 media storage,
> Queues + events-consumer Worker, and custom-domain certificates. Each has
> a VPS-native alternative (configurable S3/MinIO, DB outbox + in-process
> dispatch, Caddy on-demand TLS, deleting the OpenNext Worker path). Do not
> rip out or lock in any of these until Sir decides; this section documents
> the as-built Cloudflare setup so either route stays open.

Follow `docs/cloudflare-setup.md` in full. Summary:

- DNS: apex, `www`, `*` and `cname` → VPS IP (proxied); `media` → R2 custom
  domain.
- SSL/TLS **Full (strict)** with a Cloudflare Origin CA certificate in
  `deploy/certs/` (or Let's Encrypt DNS-01 via a Caddy DNS plugin).
- Cache rules: never cache dashboard/billing/admin/account/auth/webhooks or any
  request carrying the `bikry_session` cookie or checkout/order paths; cache
  storefront HTML, `/_next/static/*` and the media domain.
- WAF managed rules + rate limits on checkout/upload/auth; allow payment
  provider webhooks.
- R2 bucket `bikry-media` + `media.bikry.store` custom domain + S3 API token for
  the VPS.
- Queues: `pnpm queue:create` creates `bikry-events` and `bikry-events-dlq`;
  the consumer Worker needs `MAINTENANCE_SECRET` and `BIKRY_APP_URL`.

On the VPS the app has no Cloudflare Queue binding: `deliverOutbox()` consumes
inline and the maintenance cron is the backstop. The events-consumer Worker
remains for the Worker deployment path and can be retired after full VPS
cutover (decision for Sir).

## 6. First platform admin

Register the account first (or have the user sign up), then grant operator
access over the direct connection:

```bash
pnpm admin:grant you@example.com --confirm
```

This sets `auth_users.is_platform_admin` and inserts the `platform_admins`
ledger row in one transaction. It requires the email to exist in `auth_users`.
Revoke with `pnpm admin:grant you@example.com --revoke --confirm`. Sign in and
confirm `/admin` loads.

## 7. Payment providers

### UddoktaPay (default provider)

1. Install/obtain the merchant's UddoktaPay installation (self-hosted; there is
   no shared sandbox host) and note its origin, e.g. `https://pay.example.com`.
2. In the UddoktaPay panel create/serve an API key and enable the payment
   methods (bKash, Nagad, Rocket, bank).
3. Set on the VPS:

   ```env
   UDDOKTAPAY_BASE_URL=https://pay.example.com
   UDDOKTAPAY_API_KEY=<panel api key>
   ```

4. Webhook URLs. Checkout-v2 receives `webhook_url` and `redirect_url` in the
   checkout request, derived from the storefront origin at checkout time:
   - Store orders: `POST /api/v1/webhooks/payments/uddoktapay`
   - Platform subscription invoices: `POST /api/v1/webhooks/platform-payments/uddoktapay`

   If the installation has a global webhook setting, use
   `https://bikry.store/api/v1/webhooks/payments/uddoktapay`; per-checkout URLs
   take precedence. The notification is not trusted: the adapter calls
   `verify-payment` server-side and only `COMPLETED` applies. Refunds are not
   implemented (reported unavailable).

### SSLCommerz

1. Register a merchant store in the SSLCommerz panel (live and sandbox are
   separate accounts) and copy the store id and password.
2. Set `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD` and
   `SSLCOMMERZ_SANDBOX=false` for live.
3. IPN/return URLs are derived per checkout from the storefront origin:
   - Store orders: `/api/v1/webhooks/payments/sslcommerz`
   - Platform subscription invoices:
     `/api/v1/webhooks/platform-payments/sslcommerz`

   Each notification is validated with SSLCommerz's Order Validation API before
   any outcome is applied. Leaving credentials blank disables the provider in
   production (the documented shared sandbox account only works outside
   production).

### Cash on delivery (COD)

COD has **no environment variables**; it is configured per store in the
dashboard (**Store settings** → COD), stored in `store_settings`:

- enable COD, set inside-Dhaka and outside-Dhaka delivery charges and an
  optional free-delivery threshold (product subtotal), choose the advance rule
  (`NONE`, `DELIVERY_CHARGE`, `FIXED`, `PERCENT`, with fixed/percent values) and
  enter the merchant's bKash/Nagad numbers shown to shoppers.
- `GET /api/v1/public/checkout-options` exposes those numbers/charges for the
  storefront on the request `Host` (cache `s-maxage=30`, `Vary: Host`).
- `POST /api/v1/public/orders` with `paymentMethod: "cod"` calls
  `create_cod_order`: the server recomputes product price, delivery, advance and
  amount due from the database (client totals are ignored), requires a
  Bangladeshi mobile number, delivery zone/address and advance TrxID/sender when
  an advance applies, rejects a reused TrxID case-insensitively across orders
  and workspaces (`P0025`), and applies the same stock and monthly order-limit
  rules as online checkout.
- A COD order starts `PENDING_CONFIRMATION` with `advance_status = PENDING` (or
  `NONE` when no advance), `total_minor = product + delivery - advance`, and
  `amount_due_minor` unreduced until an OWNER/ADMIN verifies the advance in the
  dashboard (`verify_cod_advance`, audited as `order.cod_advance_verified` in
  `platform_audit_log`). STAFF cannot verify advances (`42501`); a second
  verification is refused (`P0019`). Only after the advance is not pending can
  the order move to `PROCESSING`/`COMPLETED`, which commits the held monthly
  usage reservation and stamps `paid_at`.
- Run `pnpm test:units` (includes `tests/units/cod.ts`, which applies
  `0010_cod.sql` in PGlite) and `pnpm db:migrate:neon -- --dry-run` before
  enabling COD. Offers, courier integrations and order-operations env/ops are
  not in this branch yet (pending merge).

## 8. Transactional email (Resend)

1. Add and verify the sending domain in Resend (add the DKIM/SPF records in
   Cloudflare DNS).
2. Create an API key and set `RESEND_API_KEY`, `EMAIL_SENDER` (e.g.
   `no-reply@bikry.store`) and `EMAIL_SENDER_NAME`.
3. Auth email (verification, reset, invitations) is sent directly by the app;
   there is no Supabase SMTP configuration step any more. Order notifications
   go through the outbox (`lib/events/handlers/email.ts`).

## 9. Smoke checklist

Run from outside the VPS after `docker compose up -d`:

```bash
# 1. Container health and internal health
docker compose ps                     # app healthy, cron + caddy running
curl -s https://bikry.store/api/v1/internal/health \
  -H "Authorization: Bearer $MAINTENANCE_SECRET" | jq
# expect HEALTHY or DEGRADED with every component readable (not UNKNOWN/UNHEALTHY)

# 2. APEX + headers + TLS
curl -sI https://bikry.store/ | grep -Ei 'HTTP/|strict-transport|x-frame|x-content-type'
curl -sI https://www.bikry.store/ | head -3

# 3. Wildcard storefront (after a store is published)
curl -sI -H 'Host: <store>.bikry.store' https://bikry.store/ | head -3

# 4. Maintenance sweep (also proves outbox/conversions/reporting)
curl -s -X POST https://bikry.store/api/v1/internal/maintenance \
  -H "Authorization: Bearer $MAINTENANCE_SECRET" | jq

# 5. Media: sign in, upload a product image, open its NEXT_PUBLIC_MEDIA_BASE_URL
#    URL and confirm 200 + cache-control immutable; check object in R2.

# 6. Signup/login + verification email; 2FA enrolment; invitation email.
# 7. Checkout with a sandbox payment provider, then confirm the order page and
#    the outbox email/conversion delivery.
# 7b. COD: enable COD + delivery/advance in Store settings, place a COD order
#     with an advance, verify the advance as OWNER (STAFF must be refused), then
#     confirm the order moves to PROCESSING/COMPLETED; a reused TrxID is refused.
# 8. Platform billing invoice payment (same provider, platform webhook path).
# 9. Admin: /admin loads; /admin/jobs, /admin/alerts empty/healthy.
# 10. Graceful stop: `docker compose stop app` finishes in-flight requests and
#     exits cleanly within 30s; `docker compose up -d app` returns healthy.
# 11. Neon: confirm a test row arrives; take a branch/PITR checkpoint (RUNBOOKS).
```

Also verify from a clean resolver: `dig @1.1.1.1 bikry.store`,
`dig @1.1.1.1 media.bikry.store`, `dig @1.1.1.1 x.bikry.store` and
`curl --resolve bikry.store:443:<VPS_IP> https://bikry.store/`.

## 10. Rollback

**Application rollback (no schema change):**

```bash
git checkout <previous-release>
docker compose build app maintenance-cron
docker compose up -d --no-deps app
docker compose up -d --no-deps maintenance-cron
docker compose ps
# then re-run the health check + smoke steps
```

Keep the previous image tagged (e.g. `docker tag bikry-app:latest
bikry-app:rollback`) before a release if you prefer `docker compose up -d` with
a pinned tag.

**Database rollback:**

- Migrations are forward-only and checksummed. Never edit an applied file; write
  a new compensating migration.
- For destructive/bad data changes, restore from a Neon **branch**/PITR
  checkpoint (see `RUNBOOKS.md` → Database restore). Point `DATABASE_URL` /
  `DATABASE_URL_UNPOOLED` at the restored branch, run the maintenance sweep, and
  verify health before repointing production.
- Baseline regeneration changes the checksum of `0002_baseline.sql`; no
  production Neon database was migrated before Phase E1. If a dev database
  applied the old baseline, recreate it (or repair `schema_migrations` once).

**Config / secret rollback:** restore `.env` from the secure copy and
`docker compose up -d` to restart with the previous values. Rotate one secret
at a time per `RUNBOOKS.md`.

## 11. Legacy cleanup notes (Phase E1)

- `scripts/configure-auth-email.ts` and `scripts/backfill-media-to-r2.ts` were
  removed (`configure:email`, `media:backfill` package scripts removed): auth
  email is application-owned Resend configuration, and the Supabase Storage →
  R2 cutover is complete. The steps are recorded in git history.
- `supabase/migrations/` is kept as the historical source that
  `scripts/build-baseline.ts` replays; see `supabase/README.md`. It is not
  imported at runtime. Full deletion is a cutover decision for Sir.
- Phase E2 ported the isolation suites to `tests/isolation-neon/` (PGlite +
  transaction-local GUC claims; `pnpm test:isolation:neon`, no env required).
  The legacy Supabase-era suites remain as specification and exit through
  `tests/helpers/env.ts`; their package scripts were renamed to `legacy:*`.
- `@supabase/supabase-js` was removed from `devDependencies` and the lockfile
  (`tests/isolation/README-neon.md`). The MFA helpers now use `pg` and the
  application-owned auth tables (`lib/auth/totp.ts`).
- No Supabase environment variables are read by app, lib, workers or scripts.

## Release verification

```bash
pnpm typecheck
pnpm lint
pnpm test:units && pnpm test:sections && pnpm test:isolation:neon
pnpm check:config
pnpm check:schema && pnpm check:schema:apply
pnpm check:commerce:apply && pnpm check:core:apply && pnpm check:rest:apply
pnpm check:admin:apply && pnpm check:premium:apply
pnpm build
```

`pnpm check:config` (and `check:config:consumer`) fails on missing required
secrets, malformed 32-byte keys, localhost URLs, partial R2 credentials or a
missing consumer var. Docker is not available on the development VM; the
Dockerfile/compose/Caddyfile checks in `tests/units/deploy-prep.ts` are
**static assertions** and do not claim an image was built. Build and smoke-test
the image on the VPS (or a Docker host) before routing production traffic.
