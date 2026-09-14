# Operational Runbooks

What to do when something is wrong. Every runbook names the surface that shows
the problem, so the first step is always the same: read the signal.

## Verifying a release

```bash
pnpm check:config                          # the deploy preflight
pnpm typecheck && pnpm lint && pnpm test   # includes the provider-failure drills
pnpm audit --prod                          # expect "No known vulnerabilities found"
```

`pnpm check:config` (and `check:config:consumer`) refuses to let a deploy go out
with a self-reference binding pointing at another Worker, a queue the consumer
does not read, a missing secret, or a `NEXT_PUBLIC_SITE_URL` still on localhost.
Each of those deploys cleanly and then does nothing, which is why it runs before
the build. `cf:deploy` already calls it.

`pnpm test` runs the isolation and privilege suites, the provider-failure drills
and the release-hygiene checks. The drills stub the provider's host only, so they
never reach a real gateway or Meta.

Two checks are deliberately outside it because they need infrastructure:

- **A fresh database builds from every migration** — `pnpm db:reset` replays them
  in order. Run it on a machine with Docker before a release; a duplicated or
  mis-numbered migration will not show up any other way.
- **Restore** — core and dedicated-tenant recovery drills need Supabase backup
  access. Do them before launch, not during an incident.

## First, read the signal

```bash
curl -s https://<your domain>/api/v1/internal/health \
  -H "Authorization: Bearer $MAINTENANCE_SECRET" | jq
```

Each component is `HEALTHY`, `DEGRADED`, `UNHEALTHY` or `UNKNOWN`, and an
`UNKNOWN` means the probe could not read its source — a monitoring problem, not
necessarily an outage. `/admin/alerts` is the ledger of what opened and resolved;
`/admin/jobs` is the queue in detail.

The maintenance sweep is the backstop for every asynchronous job:

```bash
curl -s -X POST https://<your domain>/api/v1/internal/maintenance \
  -H "Authorization: Bearer $MAINTENANCE_SECRET" | jq
```

Its response reports what each sweep did, plus the health check and the alert
transitions, so one call after an incident often explains it.

---

## Payment provider outage

**Symptom.** Checkout creation fails, or orders stay `PENDING_PAYMENT`;
`/admin/reports` shows attempts without successes for one provider.

**Check.** The provider's own status page. Confirm credentials are still valid —
`SSLCOMMERZ_*` and `SSLCOMMERZ_SANDBOX` (a sandbox flag left `true` in production
sends shoppers to a test checkout). The webhook route logs a rejected
notification with the provider's words.

**Do.** Orders are not lost: a payment attempt exists and the shopper can retry.
If the provider is down for a while, a second adapter is the mitigation the
architecture allows — the order, checkout and page-rendering logic never know
which provider is in use.

---

## Webhook verification failure spike

**Symptom.** Log lines from `payments` with a rejection reason, or unmatched
payment events in `/admin/jobs`.

**Check.** A spike across many providers means a shared secret or a public URL
changed. A spike for one provider usually means the provider rotated a
credential. Verify the amount/currency mismatch case first: a rejected callback
whose amount disagrees with our order is the system working, not failing.

**Do.** Never mark an order paid by hand to "fix" it. If a real payment was
rejected, refund or reconcile through the provider.

---

## Queue dead-letter growth

**Symptom.** `health` reports `outbox: DEGRADED`; `/admin/jobs` shows
`DEAD_LETTER` rows. Each one is a notification or a paid-order side effect a
merchant never received.

**Check.** Read `last_error` on the row. A missing `RESEND_API_KEY`/`EMAIL_SENDER`
is a deployment gap, not a transient failure.

**Do.** Fix the cause, then **Retry** the row in `/admin/jobs` (requires a
reason; audited). The retry resets the attempt budget. If a merchant's order
email is already lost, tell them — the order itself is intact.

---

## Conversion delivery dead letters

**Symptom.** `health` reports `conversion_delivery: DEGRADED`; `/admin/conversions`
shows `FAILED` deliveries.

**Check.** `last_error` distinguishes a rate limit (transient) from an invalid or
revoked token (permanent). Meta's own message is preserved; the token is never
logged.

**Do.** For an invalid token, ask the merchant to re-enter it at
`/dashboard/<ws>/stores/<id>/integrations` — that resets the verification.
Then **Retry** the failed delivery. A `Purchase` that never arrives costs
attribution, not the sale; the order is unaffected.

---

## Subscription enforcement lag

**Symptom.** `health` reports `subscription_enforcement: DEGRADED` — subscriptions
past their period end still `ACTIVE`.

**Check.** Is the maintenance sweep being called at all? The dashboard also
enforces expiry per request, so a lag here means the stored state has drifted,
not that access is open.

**Do.** Run the sweep. If it fails, its response names the failing job.

---

## Reporting lag

**Symptom.** `health` reports `reporting: DEGRADED`, or reports show a stale
"last rebuilt" time.

**Check.** `rebuild_report_daily` over a trailing window is idempotent and safe to
re-run. `reconcile_reporting` reports divergent days — a non-zero count means the
projections disagree with their source.

**Do.** Run the sweep, then re-read `/admin/reports`. Divergence that persists
after a rebuild is a bug in the rollup, not in the data.

---

## Tenant provisioning failure

**Symptom.** `health` reports `tenant_provisioning: UNHEALTHY`; `/admin/tenants`
shows a failed operation.

**Check.** Read the operation's `error_code`/`error_detail` and the step it
stopped at.

**Do.** A request performs nothing on its own by design — dedication needs the
Supabase Management API and a master key. The workspace keeps working on shared
storage until a migration completes; never switch the registry by hand.

---

## Custom-domain verification or certificate failure

**Symptom.** `/admin/domains` shows `FAILED`; `health` reports
`custom_domains: DEGRADED`. `DOMAIN_CNAME_TARGET` must be a hostname the Worker
answers on.

**Check.** Confirm the TXT (`_bikry-challenge.<hostname>`) and the CNAME are both
published and propagated. `dig +short TXT _bikry-challenge.example.com`.

**Do.** Re-run **Verify** on the store's domains page. Remember that certificate
provisioning is deferred from Cloudflare for SaaS: a verified domain resolves and
can be made canonical, but will not complete a TLS handshake until a worker has
created the custom hostname.

---

## Database unavailability or restore

**Symptom.** Broad errors, `health` components `UNKNOWN`.

**Check.** The Supabase project's status. Confirm whether the failure is the
database or the app (a bad deploy also produces `UNKNOWN`).

**Do.** Restore with Supabase's recovery features. The reporting projections are
rebuildable from source, so they are the last thing to worry about; orders,
payments and subscriptions are the ones to verify first. After a restore, run
the sweep so expiry, invoices and reporting catch up, then read `health`.

---

## Credential rotation

Rotate one at a time and verify between each:

| Credential | Where | After rotating |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | app **and** events consumer | run the sweep; confirm no `UNKNOWN` |
| `SSLCOMMERZ_*` | app | open a test checkout in sandbox first |
| `CONVERSION_TOKEN_KEY` | app **and** events consumer | stored tokens become unreadable — every store must re-enter its token |
| `MAINTENANCE_SECRET` | app, and every scheduler | update the scheduler before retiring the old value |

`CONVERSION_TOKEN_KEY` is the one with a real cost: losing it does not break
anything already delivered, but requires every merchant to paste their token
again. Store it in the same place as the other secrets, and wherever the
deployment is backed up.

---

## A cross-tenant isolation test fails

**Symptom.** `pnpm test:isolation` (or the privilege suite) fails.

**Do.** Treat it as a security incident, not a flaky test: stop deploying,
identify the migration that changed RLS or a grant, and roll it back. The suite
asserts that a modified id, a forged membership or a guessed hostname cannot
cross a workspace boundary — a failure means one of those is now possible.
