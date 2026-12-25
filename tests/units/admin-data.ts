/**
 * Phase C5 admin data layer.
 *
 * Mocked/fake database - no Postgres, no network, no Supabase env. Every
 * SQL-touching assertion runs through a fake query client that records SQL text
 * and bind parameters:
 * - platform-admin-only enforcement on reads and writes (is_platform_admin RPC)
 * - profile suspension/reactivation syncing profiles + auth_users in one flow
 * - plan edit BDT-only price guard and jsonb payload binding
 * - marketplace variant save binding
 * - withheld-orders count scoping (admin-only, RPC via GUC claim)
 *
 * Real SQL execution (RLS/GUC, baseline RPCs, transaction rollback) is covered
 * separately by `pnpm check:admin:apply` on PGlite (WASM PostgreSQL, not Neon).
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import { DatabaseGuardError } from "../../lib/db/errors.ts"
import type { QueryClient } from "../../lib/db/query.ts"
import {
  PLAN_BDT_ONLY_ERROR,
  countWithheldOrdersFromDb,
  getAdminOverviewFromDb,
  listFeaturesFromDb,
  saveMarketplaceVariantFromDb,
  savePlanFromDb,
  suspendProfileFromDb,
  reactivateProfileFromDb,
  suspendWorkspaceFromDb,
} from "../../lib/admin/repository.ts"

const { check, finish } = createChecker()

type Call = { text: string; params: unknown[] }
type Handler = (call: Call) => { rows: unknown[] }

function fakeClient(handler: Handler): {
  client: QueryClient
  calls: Call[]
} {
  const calls: Call[] = []

  const client: QueryClient = {
    async query(text, params) {
      const call = { text, params: params ?? [] }
      calls.push(call)
      return handler(call)
    },
  }

  return { client, calls }
}

function adminClient(
  options: { admin?: boolean; handler?: Handler } = {}
): { client: QueryClient; calls: Call[] } {
  const admin = options.admin ?? true

  return fakeClient((call) => {
    if (call.text.includes("is_platform_admin(")) {
      return { rows: [{ is_platform_admin: admin }] }
    }

    if (options.handler) {
      return options.handler(call)
    }

    return { rows: [] }
  })
}

async function expectGuardError(run: () => Promise<unknown>): Promise<{
  code?: string
  message: string
  isGuard: boolean
}> {
  try {
    await run()
    return { message: "", isGuard: false }
  } catch (error) {
    return {
      code: error instanceof DatabaseGuardError ? error.code : undefined,
      message: error instanceof Error ? error.message : String(error),
      isGuard: error instanceof DatabaseGuardError,
    }
  }
}

const U1 = "11111111-1111-4111-8111-111111111111"
const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const V1 = "c1111111-1111-4111-8111-111111111111"
const P1 = "b1000000-0000-4000-8000-000000000001"

async function main() {
  // -------------------------------------------------------------------------
  // Platform-admin-only enforcement
  // -------------------------------------------------------------------------

  const nonAdminRead = adminClient({ admin: false })
  const readError = await expectGuardError(() =>
    listFeaturesFromDb(nonAdminRead.client)
  )

  const nonAdminWrite = adminClient({ admin: false })
  const writeError = await expectGuardError(() =>
    suspendWorkspaceFromDb(nonAdminWrite.client, {
      workspaceId: W1,
      reason: "not allowed",
    })
  )

  const nonAdminWithheld = adminClient({ admin: false })

  check(
    "admin reads and writes refuse a non-operator with 42501 before any other query",
    readError.isGuard &&
      readError.code === "42501" &&
      writeError.isGuard &&
      writeError.code === "42501" &&
      nonAdminRead.calls.length === 1 &&
      nonAdminWrite.calls.length === 1 &&
      nonAdminRead.calls[0]?.text === "SELECT * FROM is_platform_admin()" &&
      nonAdminWrite.calls[0]?.text === "SELECT * FROM is_platform_admin()",
    { readError, writeError, calls: nonAdminWrite.calls }
  )

  const featuresAdmin = adminClient({
    handler: ({ text }) => {
      if (text.includes("from public.feature_definitions")) {
        return {
          rows: [
            {
              key: "stores.max",
              name: "Stores",
              description: "Maximum stores",
              value_type: "INTEGER",
              unit: "stores",
              is_metered: true,
            },
          ],
        }
      }
      throw new Error(`unexpected SQL: ${text}`)
    },
  })
  const features = await listFeaturesFromDb(featuresAdmin.client)

  check(
    "an operator read maps feature rows after the admin check",
    features.length === 1 &&
      features[0]?.key === "stores.max" &&
      features[0]?.isMetered === true &&
      featuresAdmin.calls[0]?.text === "SELECT * FROM is_platform_admin()",
    features
  )

  // -------------------------------------------------------------------------
  // Plan editor: BDT-only price guard and jsonb binds
  // -------------------------------------------------------------------------

  const planUsd = adminClient()
  const usdError = await expectGuardError(() =>
    savePlanFromDb(planUsd.client, {
      planId: P1,
      name: "  Standard  ",
      description: "  Edited  ",
      sortOrder: 20,
      prices: [{ currency: "USD", interval: "MONTHLY", amountMinor: 2900 }],
      entitlements: { "stores.max": 5 },
      applyToSubscribers: true,
    })
  )

  check(
    "a non-BDT plan price row is rejected before the RPC is called",
    usdError.isGuard &&
      usdError.code === "22023" &&
      usdError.message === PLAN_BDT_ONLY_ERROR &&
      planUsd.calls.length === 1 &&
      planUsd.calls.every((call) => !call.text.includes("admin_save_plan")),
    { usdError, calls: planUsd.calls }
  )

  const planBdt = adminClient({
    handler: ({ text }) => {
      if (text.includes("admin_save_plan")) {
        return { rows: [{ admin_save_plan: "v2" }] }
      }
      throw new Error(`unexpected SQL: ${text}`)
    },
  })
  await savePlanFromDb(planBdt.client, {
    planId: P1,
    name: "  Standard  ",
    description: "  Edited  ",
    sortOrder: 20,
    prices: [{ currency: "bdt", interval: "MONTHLY", amountMinor: 290000 }],
    entitlements: { "stores.max": 5, "orders.monthly": null },
    applyToSubscribers: true,
  })
  const savePlanCall = planBdt.calls.find((call) =>
    call.text.includes("admin_save_plan")
  )
  const sentPrices = JSON.parse(
    String(savePlanCall?.params[4] ?? "null")
  ) as Array<{ currency: string; amountMinor: number }>
  const sentEntitlements = JSON.parse(
    String(savePlanCall?.params[5] ?? "null")
  ) as Record<string, unknown>

  check(
    "a BDT plan edit trims text and binds prices/entitlements as jsonb strings",
    savePlanCall?.text ===
      "SELECT * FROM admin_save_plan($1, $2, $3, $4, $5, $6, $7)" &&
      savePlanCall.params[0] === P1 &&
      savePlanCall.params[1] === "Standard" &&
      savePlanCall.params[2] === "Edited" &&
      savePlanCall.params[3] === 20 &&
      typeof savePlanCall.params[4] === "string" &&
      sentPrices[0]?.currency === "bdt" &&
      sentPrices[0]?.amountMinor === 290000 &&
      typeof savePlanCall.params[5] === "string" &&
      sentEntitlements["stores.max"] === 5 &&
      sentEntitlements["orders.monthly"] === null &&
      savePlanCall.params[6] === true &&
      !savePlanCall.text.includes(P1),
    savePlanCall
  )

  // -------------------------------------------------------------------------
  // Profile suspension: profiles + auth_users sync in one transaction flow
  // -------------------------------------------------------------------------

  const suspendFake = adminClient({
    handler: ({ text }) => {
      if (text.includes("admin_suspend_profile")) return { rows: [] }
      if (text.includes("set_config")) return { rows: [] }
      if (text.startsWith("update public.auth_users")) return { rows: [] }
      throw new Error(`unexpected SQL: ${text}`)
    },
  })
  await suspendProfileFromDb(suspendFake.client, {
    userId: U1,
    reason: "  Abuse  ",
  })

  const suspendRemaining = suspendFake.calls.slice(1)
  const suspendRpc = suspendFake.calls.find((call) =>
    call.text.includes("admin_suspend_profile")
  )
  const suspendSetActor = suspendFake.calls.find((call) =>
    call.text.includes("set_config")
  )
  const suspendAuthUpdate = suspendFake.calls.find((call) =>
    call.text.startsWith("update public.auth_users")
  )

  check(
    "profile suspension flips profiles via the RPC and syncs auth_users status columns",
    suspendRpc?.text === "SELECT * FROM admin_suspend_profile($1, $2)" &&
      JSON.stringify(suspendRpc?.params) === JSON.stringify([U1, "Abuse"]) &&
      suspendSetActor?.params[0] === "app.actor" &&
      suspendSetActor?.params[1] === "service" &&
      suspendAuthUpdate !== undefined &&
      suspendAuthUpdate.text.includes("status = 'SUSPENDED'") &&
      suspendAuthUpdate.text.includes("suspended_at = now()") &&
      suspendAuthUpdate.text.includes("suspended_reason = $2") &&
      JSON.stringify(suspendAuthUpdate.params) === JSON.stringify([U1, "Abuse"]) &&
      suspendFake.calls.indexOf(suspendRpc!) <
        suspendFake.calls.indexOf(suspendSetActor!) &&
      suspendFake.calls.indexOf(suspendSetActor!) <
        suspendFake.calls.indexOf(suspendAuthUpdate!) &&
      suspendRemaining.length === 3,
    { calls: suspendFake.calls }
  )

  const reactivateFake = adminClient({
    handler: ({ text }) => {
      if (text.includes("admin_reactivate_profile")) return { rows: [] }
      if (text.includes("set_config")) return { rows: [] }
      if (text.startsWith("update public.auth_users")) return { rows: [] }
      throw new Error(`unexpected SQL: ${text}`)
    },
  })
  await reactivateProfileFromDb(reactivateFake.client, {
    userId: U1,
    reason: "  Resolved  ",
  })
  const reactivateRpc = reactivateFake.calls.find((call) =>
    call.text.includes("admin_reactivate_profile")
  )
  const reactivateAuthUpdate = reactivateFake.calls.find((call) =>
    call.text.startsWith("update public.auth_users")
  )

  check(
    "profile reactivation clears both profiles and auth_users suspension fields",
    JSON.stringify(reactivateRpc?.params) === JSON.stringify([U1, "Resolved"]) &&
      reactivateAuthUpdate?.text.includes("status = 'ACTIVE'") === true &&
      reactivateAuthUpdate?.text.includes("suspended_at = null") === true &&
      reactivateAuthUpdate?.text.includes("suspended_reason = null") === true &&
      JSON.stringify(reactivateAuthUpdate?.params) === JSON.stringify([U1]),
    { calls: reactivateFake.calls }
  )

  // -------------------------------------------------------------------------
  // Marketplace variant save
  // -------------------------------------------------------------------------

  const variantFake = adminClient({
    handler: ({ text }) => {
      if (text.includes("admin_save_marketplace_variant")) {
        return { rows: [{ admin_save_marketplace_variant: V1 }] }
      }
      throw new Error(`unexpected SQL: ${text}`)
    },
  })
  await saveMarketplaceVariantFromDb(variantFake.client, {
    variantId: V1,
    lifecycle: "PUBLISHED",
    entitlementType: "PURCHASE",
    currency: " bdt ",
    amountMinor: 50000,
  })
  const variantCall = variantFake.calls.find((call) =>
    call.text.includes("admin_save_marketplace_variant")
  )

  check(
    "marketplace variant save binds lifecycle, entitlement, currency and amount",
    variantCall?.text ===
      "SELECT * FROM admin_save_marketplace_variant($1, $2, $3, $4, $5)" &&
      JSON.stringify(variantCall?.params) ===
        JSON.stringify([V1, "PUBLISHED", "PURCHASE", "bdt", 50000]) &&
      !variantCall?.text.includes(V1),
    variantCall
  )

  // -------------------------------------------------------------------------
  // Withheld-orders count scoping
  // -------------------------------------------------------------------------

  const overviewNow = new Date("2026-12-24T00:00:00.000Z")
  const overviewFake = adminClient({
    handler: ({ text }) => {
      if (text.includes("count_withheld_orders")) {
        return { rows: [{ count_withheld_orders: 5 }] }
      }
      if (text.includes("from public.workspaces") && text.includes("count(*)")) {
        return { rows: [{ c: 2 }] }
      }
      if (text.includes("from public.stores") && text.includes("count(*)")) {
        return { rows: [{ c: 3 }] }
      }
      if (text.includes("from public.orders") && text.includes("count(*)")) {
        return { rows: [{ c: 11 }] }
      }
      if (text.includes("from public.subscriptions s")) {
        return {
          rows: [{ plan_key: "FREE", plan_name: "Free", workspaces: 2 }],
        }
      }
      throw new Error(`unexpected SQL: ${text}`)
    },
  })
  const overview = await getAdminOverviewFromDb(overviewFake.client, overviewNow)
  const withheldCall = overviewFake.calls.find((call) =>
    call.text.includes("count_withheld_orders")
  )
  const ordersCall = overviewFake.calls.find(
    (call) => call.text.includes("from public.orders") && call.text.includes("count(*)")
  )

  check(
    "the overview reads withheld orders through the admin-only RPC and scopes the 30-day cutoff",
    overview.workspaces === 2 &&
      overview.stores === 3 &&
      overview.withheldOrders === 5 &&
      overview.ordersThisMonth === 11 &&
      overview.subscriptionsByPlan[0]?.planKey === "FREE" &&
      withheldCall?.text === "SELECT * FROM count_withheld_orders()" &&
      ordersCall?.params[0] === "2026-11-24T00:00:00.000Z" &&
      overviewFake.calls.indexOf(overviewFake.calls[0]!) <
        overviewFake.calls.indexOf(withheldCall!),
    { overview, withheldCall, ordersCall, calls: overviewFake.calls }
  )

  const nonAdminOverview = await expectGuardError(() =>
    getAdminOverviewFromDb(nonAdminWithheld.client, overviewNow)
  )

  check(
    "a non-operator overview never reaches count_withheld_orders",
    nonAdminOverview.isGuard &&
      nonAdminOverview.code === "42501" &&
      nonAdminWithheld.calls.length === 1 &&
      nonAdminWithheld.calls.every(
        (call) => !call.text.includes("count_withheld_orders")
      ),
    { nonAdminOverview, calls: nonAdminWithheld.calls }
  )

  const withheldNumber = adminClient({
    handler: ({ text }) => {
      if (text.includes("count_withheld_orders")) {
        return { rows: [{ count_withheld_orders: "7" }] }
      }
      throw new Error(`unexpected SQL: ${text}`)
    },
  })
  const withheldCount = await countWithheldOrdersFromDb(withheldNumber.client)

  const withheldDenied = await expectGuardError(() =>
    countWithheldOrdersFromDb(
      adminClient({ admin: false }).client
    )
  )

  check(
    "countWithheldOrders maps pg scalars and is admin-only",
    withheldCount === 7 && withheldDenied.isGuard && withheldDenied.code === "42501",
    { withheldCount, withheldDenied }
  )

  finish("admin-data")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
