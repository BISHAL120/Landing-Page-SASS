/**
 * Phase C5 admin data layer against an in-memory PGlite.
 *
 * PGlite is WASM PostgreSQL 19, not Neon. This script proves the real SQL used
 * by the migrated admin repository applies and behaves correctly under a
 * non-owner runtime role with GUC-keyed RLS and claims:
 * - admin reads return platform-wide data only for an operator; non-admin actors
 *   are refused 42501 by public.is_platform_admin()
 * - workspace suspend/reactivate through the baseline RPCs and audit rows
 * - profile suspension/reactivation syncs profiles AND auth_users (0003) in one
 *   transaction, while self-suspension is refused and changes nothing
 * - plan editing rejects non-BDT price rows and publishes a BDT-only version
 * - marketplace variant save writes lifecycle and an active BDT price
 *
 *   pnpm check:admin:apply
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

import {
  getAdminOverviewFromDb,
  getProfileDetailFromDb,
  listFeaturesFromDb,
  listPlansFromDb,
  listProfilesFromDb,
  listWorkspacesFromDb,
  reactivateProfileFromDb,
  reactivateWorkspaceFromDb,
  saveMarketplaceVariantFromDb,
  savePlanFromDb,
  suspendProfileFromDb,
  suspendWorkspaceFromDb,
} from "../lib/admin/repository.ts"
import { databaseError, DatabaseGuardError } from "../lib/db/errors.ts"
import type { QueryClient } from "../lib/db/query.ts"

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
const FREE_PLAN = "a1000000-0000-4000-8000-000000000001"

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

  const adminRead = <T>(run: (client: QueryClient) => Promise<T>) =>
    runtimeTransaction({ actor: "service", userId: U3 }, run)

  const adminWrite = <T>(run: (client: QueryClient) => Promise<T>) =>
    runtimeTransaction({ actor: "user", userId: U3 }, run)

  // --- fixtures ------------------------------------------------------------
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `insert into public.auth_users (id, email, password_hash, is_platform_admin)
       values
         ($1, 'owner1-admincheck@example.bd', 'hash', false),
         ($2, 'owner2-admincheck@example.bd', 'hash', false),
         ($3, 'operator-admincheck@example.bd', 'hash', true)`,
      [U1, U2, U3]
    )
    await client.query(
      `insert into public.profiles (id, email, full_name)
       values
         ($1, 'owner1-admincheck@example.bd', 'Owner One'),
         ($2, 'owner2-admincheck@example.bd', 'Owner Two'),
         ($3, 'operator-admincheck@example.bd', 'Operator')`,
      [U1, U2, U3]
    )
    await client.query(
      `insert into public.platform_admins (user_id, email, note)
       values ($1, 'operator-admincheck@example.bd', 'admin apply check')`,
      [U3]
    )
    await client.query(
      `insert into public.workspaces (id, name, slug, created_by)
       values ($1, 'Admin One', 'admin-one', $2), ($3, 'Admin Two', 'admin-two', $4)`,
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
  })

  const variantId = await scalar<string>(
    `select id::text from public.marketplace_variants order by registry_key asc limit 1`
  )

  // --- admin queries isolation --------------------------------------------
  const workspacesPage = await adminRead((client) =>
    listWorkspacesFromDb(client, {})
  )
  const profilesPage = await adminRead((client) =>
    listProfilesFromDb(client, {})
  )
  const features = await adminRead((client) => listFeaturesFromDb(client))
  const overview = await adminRead((client) =>
    getAdminOverviewFromDb(client, new Date("2026-12-24T00:00:00.000Z"))
  )
  const plansBefore = await adminRead((client) => listPlansFromDb(client))
  const freeBefore = plansBefore.find((plan) => plan.key === "FREE")

  const deniedRead = await expectCode(
    () =>
      runtimeTransaction({ actor: "service", userId: U1 }, (client) =>
        listWorkspacesFromDb(client, {})
      ),
    "42501"
  )
  const deniedProfiles = await expectCode(
    () =>
      runtimeTransaction({ actor: "service", userId: U1 }, (client) =>
        listProfilesFromDb(client, {})
      ),
    "42501"
  )
  const deniedWrite = await expectCode(
    () =>
      runtimeTransaction({ actor: "user", userId: U1 }, (client) =>
        suspendWorkspaceFromDb(client, {
          workspaceId: W2,
          reason: "should not happen",
        })
      ),
    "42501"
  )

  check(
    "admin reads return platform-wide workspaces/profiles/overview for an operator",
    workspacesPage.total === 2 &&
      workspacesPage.workspaces.length === 2 &&
      profilesPage.total === 3 &&
      overview.workspaces === 2 &&
      overview.stores === 0 &&
      overview.withheldOrders === 0 &&
      overview.ordersThisMonth === 0 &&
      overview.subscriptionsByPlan.some(
        (row) => row.planKey === "FREE" && row.workspaces === 2
      ) &&
      features.length > 0 &&
      freeBefore !== undefined &&
      freeBefore.prices.every((price) => price.currency === "BDT"),
    { workspacesPage, profilesPage, overview, featuresCount: features.length }
  )

  check(
    "non-admin actors are denied admin reads and writes by the database (42501)",
    deniedRead.ok &&
      deniedProfiles.ok &&
      deniedWrite.ok &&
      (await scalar<string>(
        "select status::text from public.workspaces where id = $1",
        [W2]
      )) === "ACTIVE",
    { deniedRead, deniedProfiles, deniedWrite }
  )

  // --- workspace suspend / reactivate via baseline RPCs --------------------
  await adminWrite((client) =>
    suspendWorkspaceFromDb(client, {
      workspaceId: W1,
      reason: "Payment abuse",
    })
  )
  const suspendedWorkspace = await one<{
    status: string
    suspended_reason: string | null
  }>(
    `select status::text as status, suspended_reason
     from public.workspaces where id = $1`,
    [W1]
  )
  const suspendAudit = await scalar<number>(
    `select count(*)::int from public.platform_audit_log
     where action = 'workspace.suspended' and target_id = $1`,
    [W1]
  )

  await adminWrite((client) =>
    reactivateWorkspaceFromDb(client, { workspaceId: W1, reason: "Resolved" })
  )
  const reactivatedWorkspace = await one<{
    status: string
    suspended_reason: string | null
  }>(
    `select status::text as status, suspended_reason
     from public.workspaces where id = $1`,
    [W1]
  )
  const reactivateAudit = await scalar<number>(
    `select count(*)::int from public.platform_audit_log
     where action = 'workspace.reactivated' and target_id = $1`,
    [W1]
  )

  check(
    "workspace suspend/reactivate use the baseline RPCs and write audit rows",
    suspendedWorkspace.status === "SUSPENDED" &&
      suspendedWorkspace.suspended_reason === "Payment abuse" &&
      suspendAudit === 1 &&
      reactivatedWorkspace.status === "ACTIVE" &&
      reactivatedWorkspace.suspended_reason === null &&
      reactivateAudit === 1,
    { suspendedWorkspace, reactivatedWorkspace, suspendAudit, reactivateAudit }
  )

  // --- profile suspension sync (profiles + auth_users, 0003) ---------------
  await adminWrite((client) =>
    suspendProfileFromDb(client, { userId: U1, reason: "Abuse" })
  )
  const suspendedProfile = await one<{
    status: string
    suspended_reason: string | null
    suspended_at: Date | null
  }>(
    `select status::text as status, suspended_reason, suspended_at
     from public.profiles where id = $1`,
    [U1]
  )
  const suspendedAuth = await one<{
    status: string
    suspended_reason: string | null
    suspended_at: Date | null
  }>(
    `select status, suspended_reason, suspended_at
     from public.auth_users where id = $1`,
    [U1]
  )
  const profileAudit = await scalar<number>(
    `select count(*)::int from public.platform_audit_log
     where action = 'profile.suspended' and target_id = $1`,
    [U1]
  )

  check(
    "profile suspension syncs profiles.status and auth_users.status/suspended_* in one transaction",
    suspendedProfile.status === "SUSPENDED" &&
      suspendedProfile.suspended_reason === "Abuse" &&
      suspendedProfile.suspended_at !== null &&
      suspendedAuth.status === "SUSPENDED" &&
      suspendedAuth.suspended_reason === "Abuse" &&
      suspendedAuth.suspended_at !== null &&
      profileAudit === 1,
    { suspendedProfile, suspendedAuth, profileAudit }
  )

  const selfSuspend = await expectCode(
    () =>
      adminWrite((client) =>
        suspendProfileFromDb(client, { userId: U3, reason: "myself" })
      ),
    "22023"
  )
  const selfProfile = await one<{ status: string }>(
    `select status::text as status from public.profiles where id = $1`,
    [U3]
  )
  const selfAuth = await one<{ status: string }>(
    `select status from public.auth_users where id = $1`,
    [U3]
  )

  check(
    "self-suspension is refused and leaves both control-plane rows untouched",
    selfSuspend.ok &&
      selfProfile.status === "ACTIVE" &&
      selfAuth.status === "ACTIVE",
    { selfSuspend, selfProfile, selfAuth }
  )

  await adminWrite((client) =>
    reactivateProfileFromDb(client, { userId: U1, reason: "Resolved" })
  )
  const reactivatedProfile = await one<{
    status: string
    suspended_reason: string | null
    suspended_at: Date | null
  }>(
    `select status::text as status, suspended_reason, suspended_at
     from public.profiles where id = $1`,
    [U1]
  )
  const reactivatedAuth = await one<{
    status: string
    suspended_reason: string | null
    suspended_at: Date | null
  }>(
    `select status, suspended_reason, suspended_at
     from public.auth_users where id = $1`,
    [U1]
  )

  check(
    "profile reactivation clears profiles and auth_users suspension state",
    reactivatedProfile.status === "ACTIVE" &&
      reactivatedProfile.suspended_reason === null &&
      reactivatedProfile.suspended_at === null &&
      reactivatedAuth.status === "ACTIVE" &&
      reactivatedAuth.suspended_reason === null &&
      reactivatedAuth.suspended_at === null,
    { reactivatedProfile, reactivatedAuth }
  )

  // --- plan edit: BDT guard + version/prices/entitlements ------------------
  const versionCountBefore = await scalar<number>(
    `select count(*)::int from public.plan_versions where plan_id = $1`,
    [FREE_PLAN]
  )
  const usdReject = await expectCode(
    () =>
      adminWrite((client) =>
        savePlanFromDb(client, {
          planId: FREE_PLAN,
          name: "Free (USD)",
          description: "Must be rejected",
          sortOrder: 10,
          prices: [
            { currency: "USD", interval: "MONTHLY", amountMinor: 1000 },
          ],
          entitlements: { "stores.max": 2 },
          applyToSubscribers: true,
        })
      ),
    "22023"
  )
  const versionCountAfterReject = await scalar<number>(
    `select count(*)::int from public.plan_versions where plan_id = $1`,
    [FREE_PLAN]
  )

  await adminWrite((client) =>
    savePlanFromDb(client, {
      planId: FREE_PLAN,
      name: "Free BDT",
      description: "Edited from check:admin:apply",
      sortOrder: 10,
      prices: [
        { currency: "BDT", interval: "MONTHLY", amountMinor: 0 },
        { currency: "BDT", interval: "YEARLY", amountMinor: 2790000 },
      ],
      entitlements: { "stores.max": 2, "orders.monthly": 7 },
      applyToSubscribers: true,
    })
  )
  const latestVersion = await one<{ id: string; version: number; lifecycle: string }>(
    `select id, version, lifecycle::text as lifecycle
     from public.plan_versions
     where plan_id = $1
     order by version desc
     limit 1`,
    [FREE_PLAN]
  )
  const planPrices = await db.query<{
    currency: string
    interval: string
    amount_minor: number
    active: boolean
  }>(
    `select currency, interval::text as interval, amount_minor, active
     from public.plan_prices
     where plan_version_id = $1
     order by interval asc`,
    [latestVersion.id]
  )
  const planEntitlements = await db.query<{
    feature_key: string
    value: unknown
  }>(
    `select feature_key, value
     from public.plan_entitlements
     where plan_version_id = $1`,
    [latestVersion.id]
  )
  const w1SubscriptionVersion = await scalar<string>(
    `select plan_version_id::text from public.subscriptions where workspace_id = $1`,
    [W1]
  )
  const planAudit = await scalar<number>(
    `select count(*)::int from public.platform_audit_log
     where action = 'plan.saved' and target_id = $1`,
    [FREE_PLAN]
  )

  check(
    "plan edit rejects non-BDT prices with no new version, then publishes BDT prices/entitlements and moves subscribers",
    usdReject.ok &&
      versionCountAfterReject === versionCountBefore &&
      latestVersion.version === 2 &&
      latestVersion.lifecycle === "PUBLISHED" &&
      planPrices.rows.length === 2 &&
      planPrices.rows.every(
        (row) => row.currency === "BDT" && row.active === true
      ) &&
      planPrices.rows.some(
        (row) => row.interval === "MONTHLY" && Number(row.amount_minor) === 0
      ) &&
      planPrices.rows.some(
        (row) => row.interval === "YEARLY" && Number(row.amount_minor) === 2790000
      ) &&
      planEntitlements.rows.some(
        (row) => row.feature_key === "stores.max" && Number(row.value) === 2
      ) &&
      planEntitlements.rows.some(
        (row) => row.feature_key === "orders.monthly" && Number(row.value) === 7
      ) &&
      w1SubscriptionVersion === latestVersion.id &&
      planAudit >= 1,
    {
      usdReject,
      latestVersion,
      prices: planPrices.rows,
      entitlements: planEntitlements.rows,
      w1SubscriptionVersion,
      planAudit,
    }
  )

  // --- marketplace variant save -------------------------------------------
  await adminWrite((client) =>
    saveMarketplaceVariantFromDb(client, {
      variantId,
      lifecycle: "PUBLISHED",
      entitlementType: "PURCHASE",
      currency: "BDT",
      amountMinor: 50000,
    })
  )
  const variantRow = await one<{ lifecycle: string }>(
    `select lifecycle::text as lifecycle
     from public.marketplace_variants where id = $1`,
    [variantId]
  )
  const activePrices = await db.query<{
    entitlement_type: string
    currency: string
    amount_minor: number
  }>(
    `select entitlement_type::text as entitlement_type, currency, amount_minor
     from public.marketplace_prices
     where variant_id = $1 and active = true and active_to is null`,
    [variantId]
  )
  const variantAudit = await scalar<number>(
    `select count(*)::int from public.platform_audit_log
     where action = 'marketplace.variant_saved' and target_id = $1`,
    [variantId]
  )

  check(
    "marketplace variant save writes lifecycle and one active BDT purchase price",
    variantRow.lifecycle === "PUBLISHED" &&
      activePrices.rows.length === 1 &&
      activePrices.rows[0]?.entitlement_type === "PURCHASE" &&
      activePrices.rows[0]?.currency === "BDT" &&
      Number(activePrices.rows[0]?.amount_minor) === 50000 &&
      variantAudit >= 1,
    { variantRow, prices: activePrices.rows, variantAudit }
  )

  // --- admin detail read after the edits -----------------------------------
  const detail = await adminRead((client) => getProfileDetailFromDb(client, U1))
  const planList = await adminRead((client) => listPlansFromDb(client))
  const freeAfter = planList.find((plan) => plan.key === "FREE")

  check(
    "admin detail/list reads reflect the new state and stay operator-scoped",
    detail?.profile.email === "owner1-admincheck@example.bd" &&
      detail.isPlatformAdmin === false &&
      detail.memberships.length === 1 &&
      freeAfter?.name === "Free BDT" &&
      freeAfter.version === 2 &&
      freeAfter.prices.length === 2,
    { detail, freeAfter }
  )

  const guardError = await (async () => {
    try {
      await adminRead((client) => listProfilesFromDb(client, {}))
      return undefined
    } catch (error) {
      return error instanceof DatabaseGuardError ? error.code : undefined
    }
  })()

  check(
    "the operator transaction still passes the admin guard on subsequent reads",
    guardError === undefined
  )

  await db.close()

  if (failures > 0) {
    console.error(`\n${failures} admin apply check(s) failed.`)
    process.exit(1)
  }
  console.log(
    "\ncheck:admin:apply passed (PGlite - WASM PostgreSQL, not Neon)."
  )
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
