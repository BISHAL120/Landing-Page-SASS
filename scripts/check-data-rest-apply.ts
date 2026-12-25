/**
 * Phase C4 non-admin paths against an in-memory PGlite.
 *
 * PGlite is WASM PostgreSQL 19, not Neon. This script proves the real SQL used
 * by the migrated repositories applies and behaves correctly under a non-owner
 * runtime role with GUC-keyed RLS:
 * - marketplace catalogue ownership/install scoping and purchase ownership
 * - domain claim uniqueness, tenant scoping and deferred provisioning ops
 * - analytics event ingest, dedup, reporting rollup and traffic breakdown
 * - conversion delivery claim/settle idempotency, dead-letter and requeue
 * - tenant outbox lease/settle idempotency
 * - observability alert transitions, listing and acknowledgement isolation
 * - media metadata writes, storage quota bytes and cross-tenant denial
 * - health probe SELECT 1 + schema_migrations status
 *
 *   pnpm check:rest:apply
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

import {
  getAnalyticsSummaryFromDb,
  getTrafficBreakdownFromDb,
} from "../lib/analytics/repository.ts"
import { ingestStorefrontEventBatchWith } from "../lib/analytics/ingest.ts"
import {
  claimDeliveriesFromDb,
  getConversionIntegrationFromDb,
  requeueConversionDeliveryFromDb,
  saveStoreConversionIntegrationFromDb,
  settleDeliveryFromDb,
} from "../lib/conversions/repository.ts"
import { databaseError } from "../lib/db/errors.ts"
import { rpc, type QueryClient } from "../lib/db/query.ts"
import {
  addCustomDomainFromDb,
  applyDomainProvisioningFromDb,
  claimDomainOperationsFromDb,
  listStoreDomainsFromDb,
  recordCustomDomainCheckFromDb,
  settleDomainOperationFromDb,
} from "../lib/domains/repository.ts"
import { getLimitFromDb } from "../lib/entitlements/repository.ts"
import {
  getMarketplaceAllowanceFromDb,
  loadCatalogEntriesFromDb,
  syncSectionInstallationsFromDb,
} from "../lib/marketplace/repository.ts"
import { evaluateAlerts, type AlertTransition } from "../lib/observability/alerts.ts"
import { listPlatformAlertsFromDb } from "../lib/observability/repository.ts"
import {
  getPlatformHealth,
  type PlatformHealth,
} from "../lib/observability/health.ts"
import { publishPageFromDb, savePageDraftFromDb } from "../lib/pages/repository.ts"
import {
  createStoreFromDb,
  listProductImageRecordsFromDb,
  saveProductFromDb,
  workspaceStorageBytesFromDb,
} from "../lib/stores/repository.ts"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")

let failures = 0

function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`ok    ${label}`)
  } else {
    failures += 1
    console.error(
      `FAIL  ${label}${detail === undefined ? "" : ` - ${JSON.stringify(detail)}`}`
    )
  }
}

const U1 = "11111111-1111-4111-8111-111111111111"
const U2 = "22222222-2222-4222-8222-222222222222"
const U3 = "33333333-3333-4333-8333-333333333333"
const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const M1 = "c1111111-1111-4111-8111-111111111111"
const M2 = "c2222222-2222-4222-8222-222222222222"

type Claims = {
  actor: "user" | "service" | "public"
  userId?: string
  workspaceId?: string
}

async function main(): Promise<void> {
  const db = new PGlite()
  await db.waitReady

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8")
    try {
      await db.exec("begin")
      await db.exec(sql)
      await db.exec("commit")
      console.log(`ok    applied ${file}`)
    } catch (error) {
      await db.exec("rollback").catch(() => {})
      check(
        `apply ${file}`,
        false,
        error instanceof Error ? error.message : String(error)
      )
      await db.close()
      process.exit(1)
    }
  }

  await db.exec(`
    create table if not exists public.schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now(),
      checksum text not null
    );
  `)
  for (const file of files) {
    await db.query(
      `insert into public.schema_migrations (name, checksum)
       values ($1, $2)
       on conflict (name) do nothing`,
      [file, `test-checksum:${file}`]
    )
  }

  await db.exec("create role app_runtime nologin")
  await db.exec("grant usage on schema public to app_runtime")
  await db.exec(
    "grant select, insert, update, delete on all tables in schema public to app_runtime"
  )
  await db.exec("grant execute on all functions in schema public to app_runtime")

  const adapter: QueryClient = {
    async query(text, params) {
      const result = await db.query(text, params ?? [])
      return { rows: result.rows }
    },
  }

  const runtimeTransaction = async <T>(
    claims: Claims,
    run: (client: QueryClient) => Promise<T>
  ): Promise<T> => {
    await db.exec("set role app_runtime")
    try {
      await db.exec("begin")
      try {
        await db.query("select set_config($1, $2, true)", [
          "app.actor",
          claims.actor,
        ])
        if (claims.userId !== undefined) {
          await db.query("select set_config($1, $2, true)", [
            "app.user_id",
            claims.userId,
          ])
        }
        if (claims.workspaceId !== undefined) {
          await db.query("select set_config($1, $2, true)", [
            "app.workspace_id",
            claims.workspaceId,
          ])
        }
        const result = await run(adapter)
        await db.exec("commit")
        return result
      } catch (error) {
        await db.exec("rollback").catch(() => {})
        throw error
      }
    } finally {
      await db.exec("reset role")
    }
  }

  const scalar = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await db.query<T>(sql, params)
    const row = result.rows[0] as Record<string, unknown>
    return row[Object.keys(row)[0]] as T
  }

  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await db.query<T>(sql, params)
    return result.rows[0]
  }

  const expectCode = async (
    run: () => Promise<unknown>,
    expected: string
  ): Promise<{ ok: boolean; error?: unknown }> => {
    try {
      await run()
      return { ok: false }
    } catch (error) {
      const info = databaseError(error)
      return { ok: info.code === expected, error: info }
    }
  }

  const userTx = <T>(
    userId: string,
    workspaceId: string | undefined,
    run: (client: QueryClient) => Promise<T>
  ) =>
    runtimeTransaction({ actor: "user", userId, workspaceId }, run)

  // --- fixtures ------------------------------------------------------------
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `insert into public.auth_users (id, email, password_hash, is_platform_admin)
       values
         ($1, 'owner-rest@example.bd', 'hash', false),
         ($2, 'other-rest@example.bd', 'hash', false),
         ($3, 'admin-rest@example.bd', 'hash', true)`,
      [U1, U2, U3]
    )
    await client.query(
      `insert into public.profiles (id, email, full_name)
       values
         ($1, 'owner-rest@example.bd', 'Owner'),
         ($2, 'other-rest@example.bd', 'Other'),
         ($3, 'admin-rest@example.bd', 'Operator')`,
      [U1, U2, U3]
    )
    await client.query(
      `insert into public.platform_admins (user_id, email, note)
       values ($1, 'admin-rest@example.bd', 'test operator')`,
      [U3]
    )
    await client.query(
      `insert into public.workspaces (id, name, slug, created_by)
       values ($1, 'Rest One', 'rest-one', $2), ($3, 'Rest Two', 'rest-two', $4)`,
      [W1, U1, W2, U2]
    )
    await client.query(
      `insert into public.workspace_memberships (id, workspace_id, user_id, role)
       values ($1, $2, $3, 'OWNER'), ($4, $5, $6, 'OWNER')`,
      [M1, W1, U1, M2, W2, U2]
    )
    await client.query(
      `select public.initialize_workspace_entitlements($1, 'FREE')`,
      [W1]
    )
    await client.query(
      `select public.initialize_workspace_entitlements($1, 'FREE')`,
      [W2]
    )
    // W1 features used across the checks.
    await client.query(
      `insert into public.entitlement_grants (workspace_id, feature_key, value, reason)
       values
         ($1, 'domains.custom', 'true'::jsonb, 'rest apply check'),
         ($1, 'integrations.meta_conversion', 'true'::jsonb, 'rest apply check'),
         ($1, 'analytics.advanced', 'true'::jsonb, 'rest apply check')`,
      [W1]
    )
    await client.query(
      `insert into public.entitlement_grants (workspace_id, feature_key, value, reason)
       values ($1, 'domains.custom', 'true'::jsonb, 'rest apply check')`,
      [W2]
    )
    // Promote features/grid@1 to PLAN so the install gate can exercise limits.
    const planVariant = await scalar<string>(
      "select id::text from public.marketplace_variants where registry_key = 'features/grid@1'"
    )
    await client.query(
      `update public.marketplace_prices
       set active = false, active_to = now()
       where variant_id = $1 and active and active_to is null`,
      [planVariant]
    )
    await client.query(
      `insert into public.marketplace_prices (variant_id, entitlement_type, currency, amount_minor)
       values ($1, 'PLAN', 'BDT', 0)`,
      [planVariant]
    )
  })

  // --- stores + published storefront for S1 --------------------------------
  const store1 = await userTx(U1, W1, (client) =>
    createStoreFromDb(client, {
      workspaceId: W1,
      name: "Rest Store",
      subdomain: "rest-shop",
      currency: "BDT",
    })
  )
  const store2 = await userTx(U2, W2, (client) =>
    createStoreFromDb(client, {
      workspaceId: W2,
      name: "Other Rest Store",
      subdomain: "rest-other",
      currency: "BDT",
    })
  )
  const S1 = store1.ok ? store1.storeId : ""
  const S2 = store2.ok ? store2.storeId : ""
  check(
    "fixtures create one store per workspace",
    store1.ok && store2.ok && S1.length > 0 && S2.length > 0,
    { store1, store2 }
  )

  const savedPage = await userTx(U1, W1, (client) =>
    savePageDraftFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      document: {
        schemaVersion: 1,
        sections: [
          {
            instanceId: "hero-rest",
            component: "hero",
            variant: "split",
            version: 1,
            props: { heading: "Rest" },
          },
        ],
      },
      expectedRevision: 0,
      schemaVersion: 1,
    })
  )
  const published = await userTx(U1, W1, (client) =>
    publishPageFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      expectedRevision: 1,
    })
  )
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      "update public.stores set status = 'PUBLISHED' where id = $1",
      [S1]
    )
  })
  const HOST1 = "rest-shop.bikry.store"
  check(
    "storefront fixture is published and resolvable by its subdomain host",
    savedPage.ok &&
      savedPage.revision === 1 &&
      published.ok &&
      published.publication.sequence === 1 &&
      (await scalar<string>(
        "select store_id::text from public.resolve_storefront($1)",
        [HOST1]
      )) === S1,
    { savedPage, published }
  )

  // --- marketplace install / purchase scoping ------------------------------
  const freeInstall = await userTx(U1, W1, (client) =>
    syncSectionInstallationsFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      registryKeys: ["hero/split@1"],
      newRegistryKeys: ["hero/split@1"],
    })
  )
  const refusedPlan = await userTx(U1, W1, (client) =>
    syncSectionInstallationsFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      registryKeys: ["hero/split@1", "features/grid@1"],
      newRegistryKeys: ["features/grid@1"],
    })
  )
  const crossSync = await userTx(U2, W2, (client) =>
    syncSectionInstallationsFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      registryKeys: ["hero/split@1"],
      newRegistryKeys: ["hero/split@1"],
    })
  )
  check(
    "a free section installs; a plan section is refused on FREE; cross-tenant sync is denied",
    freeInstall.failed === false &&
      freeInstall.decisions["hero/split@1"]?.allowed === true &&
      freeInstall.decisions["hero/split@1"]?.source === "FREE" &&
      refusedPlan.failed === false &&
      refusedPlan.decisions["features/grid@1"]?.allowed === false &&
      refusedPlan.decisions["features/grid@1"]?.reason === "PLAN_LIMIT_REACHED" &&
      crossSync.failed === true &&
      Object.keys(crossSync.decisions).length === 0 &&
      Number(
        await scalar<number>(
          "select count(*)::int from public.workspace_library_items where workspace_id = $1",
          [W1]
        )
      ) === 1,
    { freeInstall, refusedPlan, crossSync }
  )

  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `insert into public.entitlement_grants (workspace_id, feature_key, value, reason)
       values ($1, 'sections.plan_included', '1'::jsonb, 'rest apply check')`,
      [W1]
    )
  })
  const planInstall = await userTx(U1, W1, (client) =>
    syncSectionInstallationsFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      registryKeys: ["hero/split@1", "features/grid@1"],
      newRegistryKeys: ["features/grid@1"],
    })
  )

  await runtimeTransaction({ actor: "service" }, async (client) => {
    const gallery = await scalar<string>(
      "select id::text from public.marketplace_variants where registry_key = 'gallery/grid@1'"
    )
    await client.query(
      `insert into public.workspace_library_items (workspace_id, variant_id, source, reason)
       values ($1, $2, 'PURCHASE', 'bought out of band')`,
      [W1, gallery]
    )
    await client.query(
      `insert into public.marketplace_purchases (workspace_id, variant_id, status, amount_minor, currency, reference, purchased_at)
       values ($1, $2, 'PAID', 50000, 'BDT', 'purchase-rest-1', now())`,
      [W1, gallery]
    )
  })

  const catalogW1 = await userTx(U1, W1, (client) =>
    loadCatalogEntriesFromDb(client, W1, { withDecisions: true, ownedOnly: false })
  )
  const catalogW2 = await userTx(U2, W2, (client) =>
    loadCatalogEntriesFromDb(client, W2, { withDecisions: false, ownedOnly: true })
  )
  const w1Gallery = catalogW1.find((entry) => entry.registryKey === "gallery/grid@1")
  const w1Features = catalogW1.find((entry) => entry.registryKey === "features/grid@1")
  const w1Hero = catalogW1.find((entry) => entry.registryKey === "hero/split@1")
  const w1Allowance = await userTx(U1, W1, (client) =>
    getMarketplaceAllowanceFromDb(client, W1)
  )
  const crossAllowance = await userTx(U2, W2, (client) =>
    getMarketplaceAllowanceFromDb(client, W1)
  )
  check(
    "catalogue shows purchase and plan ownership, installs, and scopes cross-tenant reads",
    planInstall.decisions["features/grid@1"]?.allowed === true &&
      planInstall.decisions["features/grid@1"]?.source === "PLAN" &&
      w1Gallery?.owned === true &&
      w1Gallery.ownedSource === "PURCHASE" &&
      w1Features?.owned === true &&
      w1Features.ownedSource === "PLAN" &&
      w1Features.installedStoreIds.includes(S1) &&
      w1Hero?.owned === true &&
      w1Hero.ownedSource === "FREE" &&
      w1Hero.installedStoreIds.includes(S1) &&
      w1Allowance.failed === false &&
      w1Allowance.hardLimit === 1 &&
      w1Allowance.used === 1 &&
      w1Allowance.remaining === 0 &&
      catalogW2.length === 0 &&
      crossAllowance.failed === true,
    { w1Gallery, w1Features, w1Hero, w1Allowance, crossAllowance, catalogW2 }
  )

  // --- domains: claim uniqueness, scoping, provisioning --------------------
  const domainAdded = await userTx(U1, W1, (client) =>
    addCustomDomainFromDb(client, {
      storeId: S1,
      hostname: "shop.rest.bd",
    })
  )
  const duplicateDomain = await expectCode(
    () =>
      userTx(U2, W2, (client) =>
        addCustomDomainFromDb(client, {
          storeId: S2,
          hostname: "SHOP.rest.bd",
        })
      ),
    "22023"
  )
  const secondDomain = await userTx(U2, W2, (client) =>
    addCustomDomainFromDb(client, {
      storeId: S2,
      hostname: "other.rest.bd",
    })
  )
  const w1Domains = await userTx(U1, W1, (client) =>
    listStoreDomainsFromDb(client, S1)
  )
  const crossDomains = await userTx(U1, W1, (client) =>
    listStoreDomainsFromDb(client, S2)
  )
  const directCrossDomains = await userTx(U1, W1, async (client) => {
    const result = await client.query(
      "select count(*)::int as c from public.domains where store_id = $1",
      [S2]
    )
    return Number((result.rows[0] as { c: number }).c)
  })
  check(
    "a hostname is globally claimable once; listings and direct reads are tenant-scoped",
    domainAdded.hostname === "shop.rest.bd" &&
      duplicateDomain.ok === true &&
      secondDomain.hostname === "other.rest.bd" &&
      w1Domains.some((domain) => domain.hostname === "shop.rest.bd") &&
      !w1Domains.some((domain) => domain.hostname === "other.rest.bd") &&
      crossDomains.length === 0 &&
      directCrossDomains === 0,
    { domainAdded, duplicateDomain, w1Domains, crossDomains, directCrossDomains }
  )

  await runtimeTransaction({ actor: "service" }, async (client) => {
    await recordCustomDomainCheckFromDb(client, {
      domainId: domainAdded.domain_id,
      verified: true,
      detail: "Ownership and routing both check out.",
    })
  })
  const claimedOps = await runtimeTransaction({ actor: "service" }, (client) =>
    claimDomainOperationsFromDb(client, 10)
  )
  const domainOp = claimedOps.find(
    (operation) => operation.domain_id === domainAdded.domain_id
  )
  if (domainOp) {
    await runtimeTransaction({ actor: "service" }, async (client) => {
      await applyDomainProvisioningFromDb(client, {
        domainId: domainAdded.domain_id,
        providerReference: "cf-rest-1",
        certificateStatus: "ACTIVE",
      })
      await settleDomainOperationFromDb(client, {
        operationId: domainOp.operation_id,
        state: "READY",
      })
    })
  }
  const domainRow = await one<{
    status: string
    certificate_status: string
    provider_reference: string | null
  }>(
    `select status::text as status, certificate_status, provider_reference
     from public.domains where id = $1`,
    [domainAdded.domain_id]
  )
  check(
    "a verified domain activates and its deferred operation is claimable and settled",
    domainRow.status === "ACTIVE" &&
      domainRow.certificate_status === "ACTIVE" &&
      domainRow.provider_reference === "cf-rest-1" &&
      domainOp?.kind === "PROVISION",
    { domainOp, domainRow }
  )

  // --- analytics ingest + reporting ----------------------------------------
  const CONTEXT = {
    visitorKey: "visitor-rest-1",
    sessionKey: "session-rest-1",
    referrerHost: "www.google.com",
    deviceType: "MOBILE",
    countryCode: "BD",
    consent: { analytics: true },
  }
  const batch = [
    {
      name: "PAGE_VIEW",
      dedupKey: "rest-pv-1",
      occurredAt: new Date().toISOString(),
      path: "/",
    },
    {
      name: "PAGE_VIEW",
      dedupKey: "rest-pv-2",
      occurredAt: new Date().toISOString(),
      path: "/",
    },
    {
      name: "VIEW_CONTENT",
      dedupKey: "rest-view-1",
      occurredAt: new Date().toISOString(),
      path: "/",
    },
  ]
  const ingest = await runtimeTransaction({ actor: "service" }, (client) =>
    ingestStorefrontEventBatchWith(client, {
      hostname: HOST1,
      address: "203.0.113.7",
      events: batch,
      context: CONTEXT,
      limit: 120,
      windowSeconds: 60,
    })
  )
  const ingestReplay = await runtimeTransaction({ actor: "service" }, (client) =>
    ingestStorefrontEventBatchWith(client, {
      hostname: HOST1,
      address: "203.0.113.8",
      events: batch,
      context: CONTEXT,
      limit: 120,
      windowSeconds: 60,
    })
  )
  const ingestUnknown = await runtimeTransaction({ actor: "service" }, (client) =>
    ingestStorefrontEventBatchWith(client, {
      hostname: "nobody-rest.example.com",
      address: "203.0.113.7",
      events: batch,
      context: CONTEXT,
      limit: 120,
      windowSeconds: 60,
    })
  )
  const rawEventRows = await userTx(U1, W1, async (client) => {
    const result = await client.query(
      "select count(*)::int as c from public.storefront_events"
    )
    return Number((result.rows[0] as { c: number }).c)
  })
  check(
    "events ingest once, dedup on replay, ignore unknown hosts and stay closed to merchants",
    ingest.accepted === 3 &&
      ingestReplay.accepted === 0 &&
      ingestUnknown.accepted === 0 &&
      rawEventRows === 0,
    { ingest, ingestReplay, ingestUnknown, rawEventRows }
  )

  const today = new Date().toISOString().slice(0, 10)
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      "select * from public.rebuild_report_daily($1::date, $2::date)",
      [today, today]
    )
  })
  const storeSummary = await userTx(U1, W1, (client) =>
    getAnalyticsSummaryFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      from: today,
      to: today,
    })
  )
  const workspaceSummary = await userTx(U1, W1, (client) =>
    getAnalyticsSummaryFromDb(client, {
      workspaceId: W1,
      storeId: null,
      from: today,
      to: today,
    })
  )
  const crossSummary = await userTx(U2, W2, (client) =>
    getAnalyticsSummaryFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      from: today,
      to: today,
    })
  )
  const traffic = await userTx(U1, W1, (client) =>
    getTrafficBreakdownFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      from: today,
      to: today,
    })
  )
  const trafficNoPlan = await userTx(U2, W2, (client) =>
    getTrafficBreakdownFromDb(client, {
      workspaceId: W2,
      storeId: S2,
      from: today,
      to: today,
    })
  )
  const trafficCross = await userTx(U2, W2, (client) =>
    getTrafficBreakdownFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      from: today,
      to: today,
    })
  )
  check(
    "reporting projections count views/visitors/product views and deny cross-tenant reads",
    storeSummary.ok === true &&
      storeSummary.data.totals.pageViews === 2 &&
      storeSummary.data.totals.visitors === 1 &&
      storeSummary.data.totals.productViews === 1 &&
      workspaceSummary.ok === true &&
      workspaceSummary.data.totals.pageViews === 2 &&
      crossSummary.ok === true &&
      crossSummary.data.totals.pageViews === 0 &&
      traffic.ok === true &&
      traffic.data.byReferrer.SEARCH === 2 &&
      traffic.data.byDevice.MOBILE === 2 &&
      traffic.data.byCountry.BD === 2 &&
      trafficNoPlan.ok === false &&
      trafficNoPlan.error === "ADVANCED_NOT_INCLUDED" &&
      trafficCross.ok === false,
    {
      storeSummary,
      workspaceSummary,
      crossSummary,
      traffic,
      trafficNoPlan,
      trafficCross,
    }
  )

  // --- conversions: claim/settle idempotency + requeue ---------------------
  await userTx(U1, W1, (client) =>
    saveStoreConversionIntegrationFromDb(client, {
      storeId: S1,
      pixelId: "1234567890",
      testEventCode: "",
      enabled: true,
      replaceToken: true,
      tokenCiphertext: "ciphertext-placeholder",
      tokenHint: "…abcd",
    })
  )
  const integration = await userTx(U1, W1, (client) =>
    getConversionIntegrationFromDb(client, S1)
  )
  const crossIntegration = await userTx(U2, W2, (client) =>
    getConversionIntegrationFromDb(client, S1)
  )
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `select public.record_conversion_event(
         $1, 'PURCHASE', 'SERVER', 'purchase:rest-1', now(),
         null, 9500, 'BDT', null, '{"marketing":true}'::jsonb
       )`,
      [S1]
    )
    await client.query(
      `select public.record_conversion_event(
         $1, 'PURCHASE', 'SERVER', 'purchase:rest-1', now(),
         null, 9500, 'BDT', null, '{"marketing":true}'::jsonb
       )`,
      [S1]
    )
  })
  const deliveryCount = await scalar<number>(
    "select count(*)::int from public.conversion_deliveries where store_id = $1",
    [S1]
  )
  const claim1 = await runtimeTransaction({ actor: "service" }, (client) =>
    claimDeliveriesFromDb(client, 10)
  )
  const claimWhileLeased = await runtimeTransaction({ actor: "service" }, (client) =>
    claimDeliveriesFromDb(client, 10)
  )
  const claimedDelivery = claim1.find((delivery) => delivery.store_id === S1)
  if (claimedDelivery) {
    await runtimeTransaction({ actor: "service" }, async (client) => {
      await settleDeliveryFromDb(
        client,
        claimedDelivery.delivery_id,
        true,
        undefined,
        { events_received: 1 }
      )
    })
  }
  const claimAfterSettle = await runtimeTransaction({ actor: "service" }, (client) =>
    claimDeliveriesFromDb(client, 10)
  )
  const settledDelivery = await one<{ status: string; attempts: number; delivered_at: Date | null }>(
    `select status::text as status, attempts, delivered_at
     from public.conversion_deliveries
     where id = $1`,
    [claimedDelivery?.delivery_id ?? ""]
  )
  check(
    "conversion ingest dedups, claims once under lease, settles delivered and stops returning",
    integration.integration?.pixelId === "1234567890" &&
      integration.integration.hasToken === true &&
      integration.deliveries.length === 0 &&
      crossIntegration.integration === null &&
      deliveryCount === 1 &&
      claim1.length === 1 &&
      claimedDelivery?.attempts === 1 &&
      claimWhileLeased.some(
        (delivery) => delivery.delivery_id === claimedDelivery.delivery_id
      ) === false &&
      claimAfterSettle.some(
        (delivery) => delivery.delivery_id === claimedDelivery.delivery_id
      ) === false &&
      settledDelivery.status === "DELIVERED" &&
      settledDelivery.delivered_at !== null,
    {
      integration,
      crossIntegration,
      deliveryCount,
      claim1,
      claimWhileLeased,
      claimAfterSettle,
      settledDelivery,
    }
  )

  // Failure path, dead-letter and operator requeue.
  const maxAttempts = await scalar<number>(
    "select public.conversion_delivery_max_attempts()::int"
  )
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `select public.record_conversion_event(
         $1, 'PURCHASE', 'SERVER', 'purchase:rest-2', now(),
         null, 4500, 'BDT', null, '{"marketing":true}'::jsonb
       )`,
      [S1]
    )
  })
  let failingId = ""
  for (let attempt = 0; attempt < maxAttempts + 2; attempt += 1) {
    await runtimeTransaction({ actor: "service" }, async (client) => {
      await client.query(
        `update public.conversion_deliveries
         set next_attempt_at = now() - interval '1 second'
         where store_id = $1 and status = 'PENDING'`,
        [S1]
      )
    })
    const claimed = await runtimeTransaction({ actor: "service" }, (client) =>
      claimDeliveriesFromDb(client, 10)
    )
    const target = claimed.find((delivery) => delivery.store_id === S1)
    if (!target) continue
    failingId = target.delivery_id
    await runtimeTransaction({ actor: "service" }, async (client) => {
      await settleDeliveryFromDb(
        client,
        target.delivery_id,
        false,
        "Meta 500: temporary"
      )
    })
  }
  const deadDelivery = await one<{ status: string; attempts: number; last_error: string | null }>(
    `select status::text as status, attempts, last_error
     from public.conversion_deliveries where id = $1`,
    [failingId]
  )
  const merchantRequeue = await expectCode(
    () =>
      userTx(U1, W1, (client) =>
        requeueConversionDeliveryFromDb(client, {
          deliveryId: failingId,
          reason: "please",
        })
      ),
    "42501"
  )
  const operatorRequeue = await userTx(U3, undefined, (client) =>
    requeueConversionDeliveryFromDb(client, {
      deliveryId: failingId,
      reason: "provider recovered",
    })
  )
  const requeuedDelivery = await one<{ status: string; attempts: number }>(
    `select status::text as status, attempts
     from public.conversion_deliveries where id = $1`,
    [failingId]
  )
  check(
    "a delivery past the ceiling is dead-lettered, denied to merchants and requeued by an operator",
    deadDelivery.status === "FAILED" &&
      deadDelivery.last_error === "Meta 500: temporary" &&
      merchantRequeue.ok === true &&
      operatorRequeue === undefined &&
      requeuedDelivery.status === "PENDING" &&
      requeuedDelivery.attempts === 0,
    { deadDelivery, merchantRequeue, requeuedDelivery }
  )

  // --- tenant outbox lease/settle idempotency ------------------------------
  const outboxId = "f1111111-1111-4111-8111-111111111111"
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `insert into public.tenant_outbox_events (
         id, workspace_id, store_id, topic, payload, idempotency_key, available_at
       ) values ($1, $2, $3, 'order.paid', '{}'::jsonb, 'rest-outbox-1', now() - interval '1 hour')`,
      [outboxId, W1, S1]
    )
  })
  const claimedOutbox = await runtimeTransaction({ actor: "service" }, (client) =>
    rpc<{ id: string; status: string; attempts: number }>(
      client,
      "claim_outbox_events",
      [10]
    )
  )
  const secondClaimOutbox = await runtimeTransaction({ actor: "service" }, (client) =>
    rpc<{ id: string }>(client, "claim_outbox_events", [10])
  )
  const settledOutbox = await runtimeTransaction({ actor: "service" }, (client) =>
    rpc<{ status: string }>(client, "settle_outbox_event", [outboxId, true, null])
  )
  const resettledOutbox = await runtimeTransaction({ actor: "service" }, (client) =>
    rpc<{ status: string }>(client, "settle_outbox_event", [outboxId, true, null])
  )
  check(
    "outbox claim takes a lease so a second claim skips it; settle is idempotent",
    claimedOutbox.some((row) => row.id === outboxId) &&
      secondClaimOutbox.some((row) => row.id === outboxId) === false &&
      settledOutbox[0]?.status === "DELIVERED" &&
      resettledOutbox[0]?.status === "DELIVERED",
    { claimedOutbox, secondClaimOutbox, settledOutbox, resettledOutbox }
  )

  // --- observability: alerts + health --------------------------------------
  const degraded: PlatformHealth = {
    status: "DEGRADED",
    checkedAt: new Date().toISOString(),
    components: [
      {
        component: "outbox",
        status: "DEGRADED",
        detail: "1 dead-lettered",
        observedAt: null,
      },
    ],
  }
  const healthy: PlatformHealth = {
    status: "HEALTHY",
    checkedAt: new Date().toISOString(),
    components: [
      {
        component: "outbox",
        status: "HEALTHY",
        detail: "0 queued, 0 dead-lettered",
        observedAt: null,
      },
    ],
  }
  const openedTransitions = await runtimeTransaction({ actor: "service" }, (client) =>
    evaluateAlerts(client, degraded)
  )
  const updatedTransitions = await runtimeTransaction({ actor: "service" }, (client) =>
    evaluateAlerts(client, degraded)
  )
  const resolvedTransitions = await runtimeTransaction({ actor: "service" }, (client) =>
    evaluateAlerts(client, healthy)
  )
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await rpc(client, "record_platform_alert", [
      "conversion_delivery",
      "TICKET",
      "1 dead-lettered delivery",
    ])
  })
  const alertsAdmin = await userTx(U3, undefined, (client) =>
    listPlatformAlertsFromDb(client, { status: "OPEN", offset: 0 })
  )
  const alertsMerchant = await userTx(U1, W1, (client) =>
    listPlatformAlertsFromDb(client, { status: "OPEN", offset: 0 })
  )
  const openAlert = alertsAdmin.alerts.find(
    (alert) => alert.component === "conversion_delivery"
  )
  if (openAlert) {
    await userTx(U3, undefined, (client) =>
      rpc(client, "acknowledge_platform_alert", [
        openAlert.id,
        "triaged in check",
      ])
    ).catch(() => {})
  }
  const acknowledgedAlert = (await userTx(U3, undefined, (client) =>
    listPlatformAlertsFromDb(client, { status: "OPEN", offset: 0 })
  )).alerts.find((alert) => alert.id === openAlert?.id)
  const merchantAck = await expectCode(
    () =>
      userTx(U1, W1, (client) =>
        rpc(client, "acknowledge_platform_alert", [
          openAlert?.id ?? "",
          "not mine",
        ])
      ),
    "42501"
  )
  const health = await runtimeTransaction({ actor: "service" }, (client) =>
    getPlatformHealth(client)
  )
  const dbComponent = health.components.find((entry) => entry.component === "database")
  check(
    "alert transitions open/resolve once; ledger listing and acknowledgement respect admin RLS",
    openedTransitions.some(
      (entry: AlertTransition) => entry.component === "outbox" && entry.kind === "OPENED"
    ) &&
      updatedTransitions.length === 0 &&
      resolvedTransitions.some(
        (entry: AlertTransition) => entry.component === "outbox" && entry.kind === "RESOLVED"
      ) &&
      alertsAdmin.total >= 1 &&
      openAlert?.severity === "TICKET" &&
      typeof openAlert?.openedAt === "string" &&
      alertsMerchant.total === 0 &&
      typeof acknowledgedAlert?.acknowledgedAt === "string" &&
      merchantAck.ok === true &&
      dbComponent?.status === "HEALTHY" &&
      dbComponent.detail.includes(`${files.length} migration(s)`),
    {
      openedTransitions,
      updatedTransitions,
      resolvedTransitions,
      alertsAdmin,
      alertsMerchant,
      acknowledgedAlert,
      merchantAck,
      dbComponent,
    }
  )

  // --- media metadata quota ------------------------------------------------
  const savedProduct = await userTx(U1, W1, (client) =>
    saveProductFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      productData: {
        title: "Rest Product",
        summary: "Summary",
        description: "Description",
        sku: null,
        price_minor: 9500,
        compare_at_price_minor: null,
        cost_per_item_minor: null,
        availability: "AVAILABLE",
        track_inventory: false,
        stock_quantity: 0,
        low_stock_threshold: null,
        allow_backorder: false,
        requires_shipping: true,
        weight_grams: null,
        taxable: true,
        meta_title: null,
        meta_description: null,
      },
      variantsData: [],
      addonsData: [],
      imagesData: [
        {
          storage_path: `${W1}/${S1}/rest-image-1.png`,
          alt_text: "Front",
          byte_size: 1234,
        },
        {
          storage_path: `${W1}/${S1}/rest-image-2.png`,
          alt_text: "Back",
          byte_size: 500,
        },
      ],
    })
  )
  const usedBytes = await userTx(U1, W1, (client) =>
    workspaceStorageBytesFromDb(client, W1)
  )
  const storageLimit = await userTx(U1, W1, (client) =>
    getLimitFromDb(client, W1, "storage.bytes")
  )
  const crossUsedBytes = await userTx(U2, W2, (client) =>
    workspaceStorageBytesFromDb(client, W1)
  )
  const imageRecords = await userTx(U1, W1, (client) =>
    listProductImageRecordsFromDb(client, W1, S1)
  )
  const crossImageRecords = await userTx(U2, W2, (client) =>
    listProductImageRecordsFromDb(client, W1, S1)
  )
  const foreignImageSave = await userTx(U1, W1, (client) =>
    saveProductFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      productData: { title: "Hijack" },
      variantsData: [],
      addonsData: [],
      imagesData: [
        {
          storage_path: `${W2}/${S2}/foreign.png`,
          alt_text: null,
          byte_size: 10,
        },
      ],
    })
  )
  check(
    "media metadata writes record bytes, quota sums them, and cross-tenant reads/writes are denied",
    savedProduct.ok === true &&
      usedBytes === 1734 &&
      storageLimit === 104857600 &&
      usedBytes <= (storageLimit ?? 0) &&
      crossUsedBytes === 0 &&
      imageRecords.length === 2 &&
      imageRecords.reduce((sum, row) => sum + row.byte_size, 0) === 1734 &&
      crossImageRecords.length === 0 &&
      foreignImageSave.ok === false &&
      foreignImageSave.code === "42501",
    {
      savedProduct,
      usedBytes,
      storageLimit,
      crossUsedBytes,
      imageRecords,
      crossImageRecords,
      foreignImageSave,
    }
  )

  await db.close()

  if (failures > 0) {
    console.error(`\n${failures} data-rest apply check(s) failed.`)
    process.exit(1)
  }
  console.log(
    "\ncheck:rest:apply passed (PGlite - WASM PostgreSQL, not Neon)."
  )
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
