# Legacy isolation suites — Neon/PGlite replacement status

**STATUS: Phase E2 complete. The legacy Supabase suites are preserved as
behavioural specification and are not runnable on the Neon stack. Their runnable
equivalents live in `tests/isolation-neon/` and run locally on PGlite with no
environment variables.**

- `pnpm test:isolation:neon` runs all 21 suites sequentially (559 checks),
  applying `db/migrations/0001…0006` to a fresh in-memory PGlite per suite and
  executing through the non-owner `app_runtime` role with the same
  transaction-local GUC claims (`app.actor`, `app.user_id`, `app.workspace_id`)
  that `lib/db/tenant.ts` sets in production.
- `pnpm test` = `pnpm test:units && pnpm test:sections && pnpm test:isolation:neon`
  (local, no env required).
- Legacy package scripts were renamed from `test:*` to `legacy:*`
  (`legacy:isolation`, `legacy:privileges`, …, `legacy:drills`). They exit
  immediately through `tests/helpers/env.ts` with a clear message pointing here
  and to `pnpm test:isolation:neon`; they are never part of `pnpm test`.
- Phase E2 migration `db/migrations/0006_isolation_hardening.sql` restores the
  runtime privilege boundaries lost when legacy role grants were removed from
  the baseline: column guards on `profiles`/`workspaces`/`stores`, RPC-only
  product children, write-only conversion integration tokens (safe fields via
  `get_store_conversion_integration`), `get_usage` bigint fallback, and
  service-only RPC guards.
- `@supabase/supabase-js` was removed from `devDependencies` and
  `pnpm-lock.yaml`; no file imports it. The preserved legacy suites import the
  type-only `tests/helpers/legacy-supabase.ts` shim, and the MFA helper scripts
  (`tests/helpers/enroll-mfa.ts`, `verify-mfa.ts`) now talk to the
  application-owned auth tables with `pg` + `lib/auth/totp.ts`.

## Mapping and check counts

`@electric-sql/pglite` is WASM PostgreSQL, **not** Neon. A real Neon branch run
remains the deployment verification; the PGlite harness is the local execution
engine.

| Legacy suite (spec, preserved) | Runnable suite (`tests/isolation-neon/`) | Checks | Behaviour covered |
| --- | --- | ---: | --- |
| `tests/isolation/rls-isolation.ts` | `rls-isolation.ts` | 10 | GUC-keyed RLS tenant isolation |
| `tests/isolation/privilege-escalation.ts` | `privilege-escalation.ts` | 12 | self-escalation, profile suspension, membership guards |
| `tests/isolation/entitlements.ts` | `entitlements.ts` | 33 | plan entitlements, usage reservation/commit |
| `tests/isolation/stores.ts` | `stores.ts` | 28 | store limit, subdomain uniqueness, role enforcement |
| `tests/isolation/products.ts` | `products.ts` | 35 | product/variant/addon/image writes, scoping |
| `tests/isolation/pages.ts` | `pages.ts` | 45 | draft/publish/rollback/unpublish, storefront resolver |
| `tests/isolation/commerce.ts` | `commerce.ts` | 95 | order creation, payment state machine, tenant boundary |
| `tests/isolation/billing.ts` | `billing.ts` | 32 | subscription expiry and workspace access |
| `tests/isolation/admin.ts` | `admin.ts` | 50 | operator-only plan/marketplace/suspension/withheld-count paths |
| `tests/isolation/marketplace.ts` | `marketplace.ts` | 34 | catalogue ownership, install gate, no partial writes |
| `tests/isolation/purchases.ts` | `purchases.ts` | 8 | recorded purchase grants library ownership |
| `tests/isolation/tenants.ts` | `tenants.ts` | 10 | tenant registry, operation queue, admin-only request |
| `tests/isolation/reporting.ts` | `reporting.ts` | 34 | analytics ingest, rollup idempotency, tenant visibility |
| `tests/isolation/conversions.ts` | `conversions.ts` | 23 | token write-only, consent gate, Purchase pipeline |
| `tests/isolation/domains.ts` | `domains.ts` | 31 | custom-domain claim/verify/provision/canonical lifecycle |
| `tests/isolation/health.ts` | `health.ts` | 5 | every health probe can read its source |
| `tests/isolation/alerts.ts` | `alerts.ts` | 16 | alert dedup, transition, acknowledgement, admin RLS |
| `tests/isolation/outbox.ts` | `outbox.ts` | 10 | outbox claim lease/settle idempotency |
| `tests/isolation/plans.ts` | `plans.ts` | 31 | plan changes, invoices, provider callback idempotency |
| `tests/drills/provider-failure.ts` | `provider-failure.ts` | 10 | payment replay/mismatch, conversion dead-letter, outbox retry |
| `tests/helpers/enroll-mfa.ts`, `verify-mfa.ts` | `mfa.ts` | 7 | own-auth TOTP enrollment/verification and sign-in step-up |

**Total: 21 suites, 559 checks.** Each suite prints its own per-suite count;
`tests/isolation-neon/harness.ts` is shared infrastructure, not a suite.

## Removed test dependency

`@supabase/supabase-js` is no longer installed (`package.json`,
`pnpm-lock.yaml`). No application or test module imports it: the preserved
legacy suites use `tests/helpers/legacy-supabase.ts` only to stay
type-checkable, and every one exits via `loadTestConfig()` before reaching a
client. The legacy `tests/helpers/totp.ts` remains for the preserved spec; the
runnable MFA suite uses `lib/auth/totp.ts`.
