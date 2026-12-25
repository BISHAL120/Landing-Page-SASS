# Operational Runbooks

What to do when something is wrong. Every runbook names the surface that shows
the problem, so the first step is always the same: read the signal.

## Verifying a release

```bash
pnpm check:config                          # app deploy preflight
pnpm check:config:consumer                 # events-consumer Worker preflight
pnpm typecheck && pnpm lint
pnpm test:units && pnpm test:sections
pnpm check:schema && pnpm check:schema:apply
pnpm check:commerce:apply && pnpm check:core:apply && pnpm check:rest:apply
pnpm check:admin:apply && pnpm check:premium:apply
pnpm build
```

- `check:config` fails on a missing required secret, a malformed 32-byte key, a
  localhost URL, partial R2 credentials, a missing consumer var or broken queue
  wiring. It warns for recommended values (payment providers, Neon API key,
  `ANALYTICS_HASH_SECRET`, alert webhook, R2 S3 credentials on a Worker build).
- The `check:*:apply` scripts run the real migrations in PGlite (WASM
  PostgreSQL), **not** Neon. They prove SQL/RLS/GUC behaviour; a live Neon
  branch run is still a manual pre-launch step.
- Docker is not available on the development VM. The Dockerfile/compose/Caddy
  checks in `tests/units/deploy-prep.ts` are static assertions; build and smoke
  the image on the VPS or a Docker host.
- Two checks stay manual because they need infrastructure:
  - **Neon restore drill** — restore a branch/PITR checkpoint and smoke-test it
    before launch (see "Database backup and restore").
  - **Live provider smoke** — sandbox checkout, webhook delivery and email
    delivery against the deployed origin.

## First, read the signal

```bash
curl -s https://<your domain>/api/v1/internal/health \
  -H "Authorization: Bearer $MAINTENANCE_SECRET" | jq
```

Each component is `HEALTHY`, `DEGRADED`, `UNHEALTHY` or `UNKNOWN`, and an
`UNKNOWN` means the probe could not read its source — a monitoring problem, not
necessarily an outage. `UNHEALTHY` answers 503; the Docker healthcheck fails on
any non-200. `/admin/alerts` is the ledger of what opened and resolved;
`/admin/jobs` is the queue in detail.

On the VPS, also check the containers and logs:

```bash
docker compose ps
docker compose logs --tail=200 app maintenance-cron caddy
```

The maintenance sweep is the backstop for every asynchronous job:

```bash
curl -s -X POST https://<your domain>/api/v1/internal/maintenance \
  -H "Authorization: Bearer $MAINTENANCE_SECRET" | jq
```

It runs subscription expiry, renewal invoices, abandoned-order cleanup, outbox
delivery, conversion delivery, reporting rollup/retention and domain
provisioning, and reports each sweep plus alert transitions. The VPS
`maintenance-cron` container calls it every 300 seconds over the private compose
network (`http://app:3000`).

---

## Database backup and restore (Neon)

**Backup.** Neon is the only database and keeps a continuous **point-in-time
history** (PITR) for the retention window of your plan. In addition, before a
risky change (migration, bulk admin edit) create a **branch** at the current
point — branches are copy-on-write and cheap:

```bash
# Neon console → Branches → Create branch (from main, current timestamp),
# or via API with NEON_API_KEY.
```

Record the branch name/time in the release notes. Keep `DATABASE_URL_UNPOOLED`
owner credentials in the same secret store as the other secrets; a backup you
cannot connect to is not a backup.

**Restore drill (before launch and after plan changes).** Do it to a branch,
never directly onto production:

1. Create a branch from the desired timestamp/branch.
2. Point a copy of `.env` (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`) at the
   branch's endpoints and start the app with
   `docker compose -p bikry-drill up -d app` (or run locally).
3. Run `GET /api/v1/internal/health` and `POST /api/v1/internal/maintenance`
   against it, then sign in and read a workspace/store/order.
4. Confirm the counts that matter: workspaces, stores, orders, payments,
   subscriptions, and a published storefront resolves.
5. Destroy the drill app/branch when done.

The reporting projections (`report_*`) and alert ledger are rebuildable from
source; orders, payments, subscriptions, auth users and tenant credentials are
the ones to verify first. After any restore, run the maintenance sweep so
expiry, invoices and reporting catch up, then read `health`.

**Bad migration.** The runner refuses if an applied file's checksum changed.
Migrations are forward-only: write a new compensating migration, or restore the
pre-migration branch and repoint production (in that order only if data written
after the migration can be lost and Sir accepts it). Never hand-edit
`schema_migrations` except to repair a documented baseline checksum change with
no production data.

---

## Premium tenant provisioning failure

**Symptom.** `health` reports `tenant_provisioning: UNHEALTHY` or a failed job
in `/admin/tenants/<workspaceId>`; provisioning result reports `outcome:
"failed"` with `step` and `code`.

**Check.** Read the job's `error_code` / `error_detail` and `current_step`
(`neon_create`, `migrate_schema`, `copy_rows`, `verify`, `activate`):

- `neon_unauthorized` / `neon_validation_failed` — `NEON_API_KEY` wrong/expired
  or the region id is no longer offered; fix and retry the job.
- `cap_check` / `cap_reached` — see "Neon project cap" below.
- `verification_failed` — rows copied but counts/checksums disagreed; the Neon
  project is kept for resume. Fix the cause (usually a concurrent write on the
  shared copy) and retry; verify is idempotent.
- `missing_connection_string` or decryption failure — `TENANT_DB_ENCRYPTION_KEY`
  is missing or was rotated; see credential rotation below.
- `migrate_schema` failure — inspect the tenant migration SQL; the schema runner
  is checksummed and idempotent.

**Do.** Retry the failed job from `/admin/tenants` (requires a reason; audited).
The workspace stays on shared storage until all steps complete; never edit
`tenant_databases.storage_mode`/`status` by hand. A failed provisioning leaves
the workspace serving normally from the shared copy. Downgrades reverse-copy,
verify, then retain the tenant project for the grace period; deletion is an
explicit operator action after retention only.

### Neon project cap

**Symptom.** Provisioning returns `cap_reached` with the current count and
`NEON_PROJECT_LIMIT`; no partial Neon project or job is created.

**Check.** The cap is `NEON_PROJECT_LIMIT` (default 100 for Free/Launch, set
1000 on Scale). List projects includes retained tenant projects.

**Do.** Either upgrade the Neon plan and raise `NEON_PROJECT_LIMIT`, or delete a
retained project through the operator flow (requires the retention period to
have elapsed, routing already back on shared, confirmation and a reason). Do
not delete a project directly in the Neon console while the registry still
points at it — routing would fail closed for that workspace.

### TENANT_DB_ENCRYPTION_KEY rotation

Each dedicated tenant connection string is AES-256-GCM encrypted (`v1:`
envelope, workspace-bound AAD). **Changing the key without re-encrypting makes
every existing premium tenant undecryptable** — routing and provisioning fail
closed. Safest rotation is to create new tenant connections/re-provision after
downgrade/upgrade, or add a previous-key decrypt path in a migration before
swapping the secret. For an emergency rotation: keep the old key available,
re-encrypt each `tenant_databases.connection_string_encrypted` row with the new
key through an audited script/migration, then swap and remove the old key. Do
not log plaintext connection URIs.

---

## Payment provider outage

**Symptom.** Checkout creation fails, or orders stay `PENDING_PAYMENT`;
`/admin/reports` shows attempts without successes for one provider.

**Check.** The provider's own status page. Confirm credentials are still valid —
`UDDOKTAPAY_BASE_URL`/`UDDOKTAPAY_API_KEY` (default provider, listed first) or
`SSLCOMMERZ_*` and `SSLCOMMERZ_SANDBOX` (a sandbox flag left `true` in
production sends shoppers to a test checkout and takes no live money).

Bikry is BDT-only for now. An invoice or store priced in another currency is
refused before a provider session opens — that is the launch guard, not a
provider outage.

**Do.** Orders are not lost: a payment attempt exists and the shopper can retry.
If a provider is down for a while, the second adapter is the mitigation: set the
other provider's credentials. Never mark an order paid by hand to "fix" it.

---

## COD order stuck in PENDING_CONFIRMATION or advance not verifiable

**Symptom.** A COD order stays `PENDING_CONFIRMATION`, the dashboard cannot move
it to `PROCESSING`, or advance verification fails.

**Check.** COD has no environment variables — settings live in `store_settings`
per store (`cod_enabled`, `delivery_inside_dhaka_minor`,
`delivery_outside_dhaka_minor`, `free_delivery_threshold_minor`,
`cod_advance_type`, `cod_advance_fixed_minor`, `cod_advance_percent`,
`cod_bkash_number`, `cod_nagad_number`).

- `P0024` / “Cash on delivery is not available” — `cod_enabled` is false for the
  store; check the store's settings page or `store_settings`.
- `P0025` / duplicate TrxID — the client reused an advance transaction ID
  (compared case-insensitively across all orders/workspaces); ask the shopper
  for the real bKash/Nagad TrxID; never edit the order by hand.
- `P0026` — the store's advance rule requires a TrxID and sender number that
  were not supplied; correct the store rule or have the shopper re-checkout.
- Order is `PENDING_CONFIRMATION` with `amount_due_minor` still
  product + delivery — advance is still `PENDING`. Only an **OWNER/ADMIN** can
  verify it from the order page (STAFF gets `42501`; a repeated verification
  returns `P0019`). Verification writes `advance_status = VERIFIED`,
  `amount_due_minor = total_minor`, and the audit row
  `order.cod_advance_verified` in `platform_audit_log`.
- Storefront form shows stale delivery/advance values — `GET
  /api/v1/public/checkout-options` is cached for 30 seconds per `Host`; refresh
  after saving settings. The order route always recomputes from the database.
- Verify the release applied `0010_cod.sql` (`pnpm db:migrate:neon -- --dry-run`
  and `pnpm test:units`, which includes the PGlite COD suite).

**Do.** Match the merchant's bKash/Nagad receipt (TrxID + sender) before
verifying; then move the order onward, which commits its held monthly usage slot
and stamps `paid_at`. If a verified advance was wrong, handle it as a refund
through the merchant — do not rewrite `amount_due_minor`/`advance_status`
manually. Courier integration, offers and order-operations env/ops are pending
merge; this runbook covers COD only.

---

## Webhook verification failure spike

**Symptom.** Log lines from `payments` with a rejection reason, or unmatched
payment events in `/admin/jobs`.

**Check.** A spike across many providers means a shared secret or a public URL
changed. A spike for one provider usually means the provider rotated a
credential. Verify the amount/currency mismatch case first: a rejected callback
whose amount disagrees with our order is the system working, not failing.
Cloudflare WAF rules must not block `/api/v1/webhooks/payments/*` or
`/api/v1/webhooks/platform-payments/*`; both providers require public HTTPS
reachability.

**Do.** Never mark an order paid by hand. If a real payment was rejected, refund
or reconcile through the provider.

---

## Queue dead-letter growth

**Symptom.** `health` reports `outbox: DEGRADED`; `/admin/jobs` shows
`DEAD_LETTER` rows (or Cloudflare `bikry-events-dlq` grows). Each one is a
notification or paid-order side effect a merchant never received.

**Check.** Read `last_error` on the row. A missing `RESEND_API_KEY` or
`EMAIL_SENDER` is a deployment gap, not a transient failure. On the VPS the app
has no Cloudflare Queue binding, so the outbox is consumed inline by the
maintenance sweep; if the events-consumer Worker is deployed, confirm
`MAINTENANCE_SECRET` matches the app and `BIKRY_APP_URL` is the public origin.

**Do.** Fix the cause, then **Retry** the row in `/admin/jobs` (requires a
reason; audited). If a merchant's order email is already lost, tell them — the
order itself is intact.

---

## Conversion delivery dead letters

**Symptom.** `health` reports `conversion_delivery: DEGRADED`;
`/admin/conversions` shows `FAILED` deliveries.

**Check.** `last_error` distinguishes a rate limit (transient) from an invalid or
revoked token (permanent). Meta's own message is preserved; the token is never
logged. A missing/malformed `CONVERSION_TOKEN_KEY` makes every delivery fail
decryption.

**Do.** For an invalid token, ask the merchant to re-enter it at
`/dashboard/<ws>/stores/<id>/integrations` — that resets verification. Then
**Retry** the failed delivery. A `Purchase` that never arrives costs
attribution, not the sale.

---

## Subscription enforcement lag

**Symptom.** `health` reports `subscription_enforcement: DEGRADED` — subscriptions
past their period end still `ACTIVE`.

**Check.** Is `maintenance-cron` running and calling the endpoint? The dashboard
also enforces expiry per request, so a lag here means the stored state has
drifted, not that access is open.

**Do.** Run the sweep. If it fails, its response names the failing job.

---

## Reporting lag

**Symptom.** `health` reports `reporting: DEGRADED`, or reports show a stale
"last rebuilt" time.

**Check.** `rebuild_report_daily` over a trailing window is idempotent and safe to
re-run. `reconcile_reporting` reports divergent days.

**Do.** Run the sweep, then re-read `/admin/reports`. Divergence that persists
after a rebuild is a bug in the rollup, not in the data.

---

## Media upload failure

**Symptom.** Upload returns 503 "Image storage is not configured" or 500; image
URLs 404.

**Check.** On the VPS the app needs `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY` (and `R2_BUCKET_NAME`, default `bikry-media`); partial
credentials are a config error (`pnpm check:config`). Confirm the R2 API token
has Object Read & Write on the bucket, the bucket name matches `R2_BUCKET_NAME`
/ `wrangler.jsonc` `MEDIA_BUCKET`, and `NEXT_PUBLIC_MEDIA_BASE_URL` resolves to
the R2 custom domain (`media.bikry.store`) or the app media route.

**Do.** Fix the credential/config, restart `app`, re-test with a small PNG. The
database row is only written after the object upload and head-check succeed.

---

## Custom-domain verification or certificate failure

**Symptom.** `/admin/domains` shows `FAILED`; `health` reports
`custom_domains: DEGRADED`.

**Check.** Confirm the TXT (`_bikry-challenge.<hostname>`) and the CNAME to
`DOMAIN_CNAME_TARGET` (`cname.bikry.store`) are both published and propagated:
`dig +short TXT _bikry-challenge.example.com`. `CLOUDFLARE_API_TOKEN` needs SSL
and Certificates (Edit) + Cloudflare for SaaS scopes, `CLOUDFLARE_ZONE_ID` must
be the zone, and `cname.bikry.store` must be the fallback origin.

**Do.** Re-run **Verify** on the store's domains page. Certificate provisioning
is deferred to the maintenance sweep: a verified domain resolves and can be made
canonical, but will not complete a TLS handshake until the sweep creates the
custom hostname. Fix credentials and run the sweep.

---

## Database unavailability

**Symptom.** Broad errors, `health` components `UNKNOWN`, containers unhealthy.

**Check.** Neon project status (console) and resource/connection limits. Confirm
whether the failure is the database or the app (a bad deploy also produces
`UNKNOWN`): `docker compose logs app`. Check `DATABASE_URL` uses the pooled
endpoint and the runtime role `app_runtime` exists with grants; check the Neon
connection limit versus the app pool (10 connections) plus cron.

**Do.** If the database is down, wait/restore per "Database backup and restore".
If the app role is missing/broken, recreate/re-grant it as the owner. After
recovery run the maintenance sweep and read `health`.

---

## Courier booking (Steadfast / Pathao / RedX)

All three provider API shapes are **UNVERIFIED live** (mocked HTTP tests only);
confirm with one real parcel per provider before relying on booking, status
sync or tracking links. Per-store credentials are entered in the store's
courier settings and stored encrypted (`COURIER_ENCRYPTION_KEY`); Pathao needs
client id/secret + merchant username/password, RedX a single API access token,
Steadfast an API key + secret key. Pathao and RedX also require the numeric
pickup store id from the merchant panel — enabling or booking without it fails
closed with a settings message and no provider call.

Status webhooks go to `/api/v1/webhooks/courier/{steadfast|pathao|redx}` with
the `COURIER_WEBHOOK_SECRET` as `?token=` or the `x-courier-webhook-secret`
header. Unset secret closes the receiver (503); a wrong token returns 401;
duplicate events are acknowledged without re-applying. If webhooks are not
configured at the provider, sellers can still sync status manually from the
order page. A store with no enabled provider simply shows no booking controls
— orders are unaffected.

---

## Credential rotation

Rotate one at a time and verify between each. Updating `.env` then
`docker compose up -d` restarts the app and cron.

| Credential | Where | After rotating |
| --- | --- | --- |
| `DATABASE_URL_UNPOOLED` (owner) | migrations/admin shell | run `pnpm db:migrate:neon -- --dry-run` to confirm connectivity |
| `DATABASE_URL` (`app_runtime` password) | VPS `.env` | recreate role password as owner, restart app, read `health` |
| `MAINTENANCE_SECRET` | app, `maintenance-cron`, events-consumer Worker, any scheduler, health probes | update scheduler/worker before retiring the old value; health returns 404 if it mismatches |
| `CONVERSION_TOKEN_KEY` | app | existing stored tokens become unreadable — every store must re-enter its token |
| `COURIER_ENCRYPTION_KEY` | app | existing store courier credentials become unreadable — every store must re-enter its Steadfast, Pathao or RedX credentials |
| `COURIER_WEBHOOK_SECRET` | app + courier provider webhook URLs | update each provider's webhook URL/token before retiring the old secret; the receiver returns 401 for a stale token |
| `AUTH_TOTP_ENCRYPTION_KEY` | app | all existing TOTP factors become unreadable; users must re-enroll (reset their factors or they will fail 2FA) |
| `TENANT_DB_ENCRYPTION_KEY` | app | existing premium tenant connection strings cannot be decrypted, breaking routing/provisioning until re-encrypted with the new key (keep old key for decrypt while re-encrypting) |
| `RESEND_API_KEY` | app | send a password reset and confirm delivery |
| `UDDOKTAPAY_API_KEY` | app + provider panel | open a sandbox/test checkout first |
| `SSLCOMMERZ_*` | app + provider panel | open a sandbox checkout first; keep `SSLCOMMERZ_SANDBOX=false` in production |
| `CLOUDFLARE_API_TOKEN` | app | run the maintenance sweep; confirm custom-domain operations succeed |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | app | upload and fetch a test image |
| `NEON_API_KEY` | app | run a dry premium provisioning attempt or check `/admin/tenants` |
| SSH / VPS access | host | rotate keys in `~/.ssh/authorized_keys`; confirm Docker access still works |

Store every secret in your password manager and wherever the VPS backups are
kept. `AUTH_TOTP_ENCRYPTION_KEY`, `TENANT_DB_ENCRYPTION_KEY`,
`CONVERSION_TOKEN_KEY` and `COURIER_ENCRYPTION_KEY` are the ones with
user-visible recovery costs.

---

## A cross-tenant isolation test fails

**Symptom.** A migration/apply check (`pnpm check:schema:apply`, `check:*:apply`,
`pnpm test:isolation:neon`) fails an isolation assertion.

**Do.** Treat it as a security incident, not a flaky test: stop deploying,
identify the migration or policy change that altered RLS/grants, and fix it with
a new migration. The checks assert a modified id, forged membership or guessed
hostname cannot cross a workspace boundary — a failure means one is now
possible. For premium tenants, also confirm routing never falls back to shared
on a registry error (`routeTenant` fails closed).
