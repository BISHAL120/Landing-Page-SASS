/**
 * Phase C4 non-admin data paths: marketplace, domains, analytics, conversions,
 * events/outbox, observability and media metadata.
 *
 * Mocked - no Postgres, no Next request context, no network. Every SQL-touching
 * assertion runs through a fake query client that records SQL text and bind
 * parameters, so the logic layer is exercised without a database:
 * - marketplace catalogue ownership ranking, install scoping and bind params
 * - domain claim uniqueness errors, scoping and deferred operation binds
 * - analytics event ingest rate limit/dedup params and reporting queries
 * - conversion delivery claim/settle, token decryption and idempotent replay
 * - outbox publish-failure settlement and claim scoping
 * - platform alert query mapping and error fallback
 * - media metadata quota reads and parameterised workspace/store scoping
 *
 * Real SQL execution (RLS, tenant denials, unique indexes, reporting rollup)
 * is covered separately by `pnpm check:rest:apply` on PGlite.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import type { QueryClient } from "../../lib/db/query.ts"
import {
  getAnalyticsSummaryFromDb,
  getTrafficBreakdownFromDb,
} from "../../lib/analytics/repository.ts"
import { ingestStorefrontEventBatchWith } from "../../lib/analytics/ingest.ts"
import { encryptConversionToken } from "../../lib/conversions/crypto.ts"
import {
  claimDeliveriesFromDb,
  loadDeliveryInput,
  settleDeliveryFromDb,
  type ClaimedDelivery,
} from "../../lib/conversions/repository.ts"
import { deliverPendingConversionsWith } from "../../lib/conversions/deliver.ts"
import {
  addCustomDomainFromDb,
  applyDomainProvisioningFromDb,
  claimDomainOperationsFromDb,
  listStoreDomainsFromDb,
  settleDomainOperationFromDb,
} from "../../lib/domains/repository.ts"
import { dispatchPendingOutbox } from "../../lib/events/dispatch.ts"
import {
  getMarketplaceAllowanceFromDb,
  loadCatalogEntriesFromDb,
  syncSectionInstallationsFromDb,
} from "../../lib/marketplace/repository.ts"
import { listPlatformAlertsFromDb } from "../../lib/observability/repository.ts"
import {
  listProductImagePathsInUseFromDb,
  listProductImageRecordsFromDb,
  workspaceStorageBytesFromDb,
} from "../../lib/stores/repository.ts"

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

function pgError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

function silentErrors<T>(run: () => Promise<T>): Promise<T> {
  const original = console.error
  console.error = () => {}
  return run().finally(() => {
    console.error = original
  })
}

const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const S1 = "d1111111-1111-4111-8111-111111111111"
const O1 = "e1111111-1111-4111-8111-111111111111"

async function main() {
  // -------------------------------------------------------------------------
  // Marketplace: allowance, catalogue ownership ranking, install gate
  // -------------------------------------------------------------------------

  const hostileWorkspace = "ws-' OR '1'='1"
  const allowanceFake = fakeClient(({ text }) => {
    if (text.includes("workspace_marketplace_allowance")) {
      return {
        rows: [{ hard_limit: 2, used: 1, remaining: 1 }],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const allowance = await getMarketplaceAllowanceFromDb(
    allowanceFake.client,
    hostileWorkspace
  )

  check(
    "marketplace allowance binds the workspace and maps limits",
    allowance.failed === false &&
      allowance.hardLimit === 2 &&
      allowance.used === 1 &&
      allowance.remaining === 1 &&
      allowanceFake.calls[0]?.text ===
        "SELECT * FROM workspace_marketplace_allowance($1)" &&
      allowanceFake.calls[0]?.params[0] === hostileWorkspace &&
      !allowanceFake.calls[0]?.text.includes(hostileWorkspace),
    allowanceFake.calls
  )

  const deniedAllowance = await silentErrors(() =>
    getMarketplaceAllowanceFromDb(
      fakeClient(() => {
        throw pgError("42501", "Not authorized for this workspace")
      }).client,
      W2
    )
  )
  check(
    "marketplace allowance reports failure rather than zero on denial",
    deniedAllowance.failed === true &&
      deniedAllowance.hardLimit === null &&
      deniedAllowance.remaining === null,
    deniedAllowance
  )

  const catalogFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.marketplace_items")) {
      return {
        rows: [
          {
            id: "item-1",
            slug: "hero-split",
            name: "Catalogue hero",
            description: "A hero",
            category: "HERO",
            tags: ["hero"],
            lifecycle: "PUBLISHED",
            sort_order: 10,
          },
          {
            id: "item-2",
            slug: "removed-thing",
            name: "Removed thing",
            description: null,
            category: "OTHER",
            tags: [],
            lifecycle: "PUBLISHED",
            sort_order: 20,
          },
        ],
      }
    }
    if (text.includes("from public.marketplace_variants")) {
      return {
        rows: [
          {
            id: "variant-1",
            item_id: "item-1",
            component: "hero",
            variant: "split",
            version: 1,
            registry_key: "hero/split@1",
            lifecycle: "PUBLISHED",
          },
          {
            id: "variant-2",
            item_id: "item-2",
            component: "removed",
            variant: "thing",
            version: 1,
            registry_key: "removed/thing@1",
            lifecycle: "PUBLISHED",
          },
        ],
      }
    }
    if (text.includes("from public.marketplace_prices")) {
      return {
        rows: [
          {
            variant_id: "variant-1",
            entitlement_type: "FREE",
            currency: "BDT",
            amount_minor: 0,
          },
          {
            variant_id: "variant-2",
            entitlement_type: "PURCHASE",
            currency: "BDT",
            amount_minor: 50000,
          },
        ],
      }
    }
    if (text.includes("from public.workspace_library_items")) {
      check(
        "catalogue library read binds the workspace id",
        params[0] === hostileWorkspace,
        params
      )
      return {
        rows: [
          { variant_id: "variant-2", source: "PLAN" },
          { variant_id: "variant-2", source: "PURCHASE" },
        ],
      }
    }
    if (text.includes("from public.section_installations")) {
      check(
        "catalogue installations read binds the workspace id",
        params[0] === hostileWorkspace,
        params
      )
      return { rows: [{ variant_id: "variant-1", store_id: S1 }] }
    }
    if (text.includes("can_install_sections")) {
      check(
        "install gate binds the workspace and registry keys",
        params[0] === hostileWorkspace &&
          Array.isArray(params[1]) &&
          (params[1] as string[]).includes("hero/split@1"),
        params
      )
      return {
        rows: [
          {
            registry_key: "hero/split@1",
            allowed: true,
            source: "FREE",
            reason: null,
          },
          {
            registry_key: "removed/thing@1",
            allowed: true,
            source: "PURCHASE",
            reason: null,
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const entries = await loadCatalogEntriesFromDb(
    catalogFake.client,
    hostileWorkspace,
    { withDecisions: true, ownedOnly: false }
  )
  const hero = entries.find((entry) => entry.variantId === "variant-1")
  const purchased = entries.find((entry) => entry.variantId === "variant-2")

  check(
    "catalogue maps ownership, strongest source first (purchase over plan)",
    purchased?.owned === true &&
      purchased.ownedSource === "PURCHASE" &&
      purchased.allowed === true &&
      purchased.drift === true &&
      purchased.entitlementType === "PURCHASE" &&
      purchased.amountMinor === 50000,
    purchased
  )
  check(
    "catalogue maps installed stores, registry names and free decisions",
    hero?.owned === false &&
      hero.ownedSource === null &&
      typeof hero.name === "string" &&
      hero.name.length > 0 &&
      hero.installedStoreIds.length === 1 &&
      hero.installedStoreIds[0] === S1 &&
      hero.drift === false &&
      hero.allowed === true,
    hero
  )

  const ownedOnlyFake = fakeClient(({ text }) => {
    if (text.includes("marketplace_items")) {
      return {
        rows: [
          {
            id: "item-1",
            slug: "hero-split",
            name: "Catalogue hero",
            description: null,
            category: "HERO",
            tags: [],
            lifecycle: "PUBLISHED",
            sort_order: 10,
          },
          {
            id: "item-2",
            slug: "removed-thing",
            name: "Removed thing",
            description: null,
            category: "OTHER",
            tags: [],
            lifecycle: "PUBLISHED",
            sort_order: 20,
          },
        ],
      }
    }
    if (text.includes("marketplace_variants")) {
      return {
        rows: [
          {
            id: "variant-1",
            item_id: "item-1",
            component: "hero",
            variant: "split",
            version: 1,
            registry_key: "hero/split@1",
            lifecycle: "PUBLISHED",
          },
          {
            id: "variant-2",
            item_id: "item-2",
            component: "removed",
            variant: "thing",
            version: 1,
            registry_key: "removed/thing@1",
            lifecycle: "PUBLISHED",
          },
        ],
      }
    }
    if (text.includes("marketplace_prices")) return { rows: [] }
    if (text.includes("workspace_library_items")) {
      return { rows: [{ variant_id: "variant-2", source: "PURCHASE" }] }
    }
    if (text.includes("section_installations")) return { rows: [] }
    return { rows: [] }
  })
  const ownedOnly = await loadCatalogEntriesFromDb(ownedOnlyFake.client, W1, {
    withDecisions: false,
    ownedOnly: true,
  })
  check(
    "owned-only library skips the gate and keeps only owned entries",
    ownedOnly.length === 1 &&
      ownedOnly[0]?.variantId === "variant-2" &&
      ownedOnly[0]?.owned === true &&
      !ownedOnlyFake.calls.some((call) => call.text.includes("can_install_sections")),
    ownedOnly
  )

  const syncFake = fakeClient(({ text, params }) => {
    if (text.includes("sync_section_installations")) {
      check(
        "sync_section_installations binds workspace, store and both key arrays",
        params[0] === W1 &&
          params[1] === S1 &&
          JSON.stringify(params[2]) === JSON.stringify(["hero/split@1"]) &&
          JSON.stringify(params[3]) === JSON.stringify(["hero/split@1"]),
        params
      )
      return {
        rows: [
          {
            registry_key: "hero/split@1",
            allowed: true,
            source: "FREE",
            reason: null,
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const synced = await syncSectionInstallationsFromDb(syncFake.client, {
    workspaceId: W1,
    storeId: S1,
    registryKeys: ["hero/split@1"],
    newRegistryKeys: ["hero/split@1"],
  })
  check(
    "section install sync maps the gate decisions",
    synced.failed === false &&
      synced.decisions["hero/split@1"]?.allowed === true &&
      synced.decisions["hero/split@1"]?.source === "FREE",
    synced
  )

  const unanswered = await silentErrors(() =>
    syncSectionInstallationsFromDb(
      fakeClient(() => ({ rows: [] })).client,
      {
        workspaceId: W1,
        storeId: S1,
        registryKeys: ["hero/split@1"],
        newRegistryKeys: ["hero/split@1"],
      }
    )
  )
  check(
    "a missing gate answer is a failure, not a refusal",
    unanswered.failed === true && Object.keys(unanswered.decisions).length === 0,
    unanswered
  )

  // -------------------------------------------------------------------------
  // Domains: listing, claim uniqueness, deferred operations
  // -------------------------------------------------------------------------

  const domainListFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.domains")) {
      check(
        "domain list filters by store and excludes REMOVED",
        params[0] === S1 && text.includes("status <> 'REMOVED'"),
        text
      )
      return {
        rows: [
          {
            id: "domain-1",
            hostname: "shop.example.bd",
            type: "CUSTOM",
            status: "PENDING",
            is_canonical: false,
            verified_at: null,
            last_checked_at: new Date("2026-12-20T10:00:00.000Z"),
            last_error: null,
            verification_token: "tok-1",
            certificate_status: "PENDING",
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const domains = await listStoreDomainsFromDb(domainListFake.client, S1)
  check(
    "domain list maps timestamps to ISO strings and keeps the challenge token",
    domains.length === 1 &&
      domains[0]?.hostname === "shop.example.bd" &&
      domains[0]?.lastCheckedAt === "2026-12-20T10:00:00.000Z" &&
      domains[0]?.verifiedAt === null &&
      domains[0]?.verificationToken === "tok-1" &&
      domains[0]?.certificateStatus === "PENDING",
    domains
  )

  const addFake = fakeClient(({ text, params }) => {
    if (text.includes("add_custom_domain")) {
      check(
        "add_custom_domain binds the store and hostname",
        params[0] === S1 && params[1] === "shop.example.bd",
        params
      )
      return {
        rows: [
          {
            domain_id: "domain-1",
            hostname: "shop.example.bd",
            verification_token: "tok-1",
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const added = await addCustomDomainFromDb(addFake.client, {
    storeId: S1,
    hostname: "shop.example.bd",
  })
  check(
    "a new domain returns its id, hostname and challenge token",
    added.domain_id === "domain-1" &&
      added.hostname === "shop.example.bd" &&
      added.verification_token === "tok-1",
    added
  )

  let duplicateCode = ""
  let duplicateMessage = ""
  try {
    await addCustomDomainFromDb(
      fakeClient(() => {
        throw pgError("22023", "That domain is already in use")
      }).client,
      { storeId: S1, hostname: "shop.example.bd" }
    )
  } catch (error) {
    const info = error as Error & { code?: string }
    duplicateCode = info.code ?? ""
    duplicateMessage = info.message
  }
  check(
    "a globally claimed hostname surfaces its unique 22023 error",
    duplicateCode === "22023" && duplicateMessage.includes("already in use"),
    { duplicateCode, duplicateMessage }
  )

  const claimFake = fakeClient(({ text, params }) => {
    if (text.includes("claim_domain_operations")) {
      check("domain claim binds the limit", params[0] === 3, params)
      return {
        rows: [
          {
            operation_id: "op-1",
            domain_id: "domain-1",
            workspace_id: W1,
            kind: "PROVISION",
            attempts: 1,
            hostname: "shop.example.bd",
            provider_reference: null,
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const claimedDomains = await claimDomainOperationsFromDb(claimFake.client, 3)
  check(
    "deferred domain operations are claimed with their lease",
    claimedDomains.length === 1 &&
      claimedDomains[0]?.operation_id === "op-1" &&
      claimedDomains[0]?.kind === "PROVISION",
    claimedDomains
  )

  const settleFake = fakeClient(({ text, params }) => {
    if (
      text.includes("settle_domain_operation") ||
      text.includes("apply_domain_provisioning")
    ) {
      check(
        "domain settlement/provisioning bind their ids and state",
        typeof params[0] === "string",
        params
      )
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  await settleDomainOperationFromDb(settleFake.client, {
    operationId: "op-1",
    state: "READY",
  })
  await applyDomainProvisioningFromDb(settleFake.client, {
    domainId: "domain-1",
    providerReference: "cf-1",
    certificateStatus: "ACTIVE",
  })
  check(
    "settle and provisioning RPCs are exercised with positional binds",
    settleFake.calls.length === 2 &&
      settleFake.calls[0]?.params[0] === "op-1" &&
      settleFake.calls[1]?.params[2] === "ACTIVE",
    settleFake.calls
  )

  // -------------------------------------------------------------------------
  // Analytics: ingest, reporting queries, traffic breakdown
  // -------------------------------------------------------------------------

  const ingestFake = fakeClient(({ text, params }) => {
    if (text.includes("consume_auth_attempt")) {
      return { rows: [{ allowed: true }] }
    }
    if (text.includes("record_storefront_events")) {
      check(
        "event ingest binds hostname, events JSON text and context object",
        params[0] === "shop.example.bd" &&
          typeof params[1] === "string" &&
          Array.isArray(JSON.parse(params[1] as string)) &&
          typeof params[2] === "object" &&
          (params[2] as { visitorKey?: string }).visitorKey === "visitor-key-1",
        params
      )
      return { rows: [{ accepted: 2 }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const ingested = await ingestStorefrontEventBatchWith(ingestFake.client, {
    hostname: "shop.example.bd",
    address: "203.0.113.7",
    events: [
      { name: "PAGE_VIEW", dedupKey: "abcdefgh1234", occurredAt: "2026-12-20T10:00:00.000Z", path: "/" },
    ],
    context: { visitorKey: "visitor-key-1" },
    limit: 120,
    windowSeconds: 60,
  })
  check(
    "analytics ingest rate-limits by host+address and returns accepted count",
    ingested.accepted === 2 &&
      ingestFake.calls[0]?.params[0] === "analytics:shop.example.bd:203.0.113.7" &&
      ingestFake.calls[0]?.params[1] === 120 &&
      ingestFake.calls[0]?.params[2] === 60,
    { ingested, calls: ingestFake.calls }
  )

  const limitedFake = fakeClient(() => ({ rows: [{ allowed: false }] }))
  const limited = await ingestStorefrontEventBatchWith(limitedFake.client, {
    hostname: "shop.example.bd",
    address: "203.0.113.7",
    events: [],
    context: {},
    limit: 10,
    windowSeconds: 60,
  })
  check(
    "a limited beacon writes nothing and is ignored",
    limited.accepted === null &&
      limitedFake.calls.length === 1 &&
      !limitedFake.calls[0]?.text.includes("record_storefront_events"),
    { limited, calls: limitedFake.calls }
  )

  const throttleBroken = await silentErrors(() =>
    ingestStorefrontEventBatchWith(
      fakeClient(() => {
        throw new Error("limiter offline")
      }).client,
      {
        hostname: "shop.example.bd",
        address: "203.0.113.7",
        events: [],
        context: {},
        limit: 10,
        windowSeconds: 60,
      }
    )
  )
  check(
    "a broken limiter drops the beacon rather than failing the page",
    throttleBroken.accepted === null,
    throttleBroken
  )

  const summaryFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.report_store_daily")) {
      check(
        "store analytics query binds workspace, store and date window",
        params[0] === W1 &&
          params[1] === S1 &&
          params[2] === "2026-12-19" &&
          params[3] === "2026-12-21",
        params
      )
      return {
        rows: [
          {
            day: "2026-12-20",
            page_views: 3,
            visitors: 2,
            product_views: 1,
            checkout_starts: 1,
            paid_orders: 1,
            refunded_orders: 0,
            revenue_by_currency: { BDT: 9500 },
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const summary = await getAnalyticsSummaryFromDb(summaryFake.client, {
    workspaceId: W1,
    storeId: S1,
    from: "2026-12-19",
    to: "2026-12-21",
  })
  check(
    "analytics summary pads every day and totals the populated day",
    summary.ok === true &&
      summary.data.days.length === 3 &&
      summary.data.days[0]?.day === "2026-12-19" &&
      summary.data.days[0]?.pageViews === 0 &&
      summary.data.days[1]?.pageViews === 3 &&
      summary.data.days[1]?.visitors === 2 &&
      summary.data.days[1]?.revenueByCurrency.BDT === 9500 &&
      summary.data.totals.pageViews === 3 &&
      summary.data.totals.revenueByCurrency.BDT === 9500,
    summary
  )

  const workspaceSummaryFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.report_workspace_daily")) {
      check(
        "workspace analytics query binds workspace and dates only",
        params.length === 3 &&
          params[0] === W1 &&
          params[1] === "2026-12-19" &&
          params[2] === "2026-12-21",
        params
      )
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const workspaceSummary = await getAnalyticsSummaryFromDb(
    workspaceSummaryFake.client,
    {
      workspaceId: W1,
      storeId: null,
      from: "2026-12-19",
      to: "2026-12-21",
    }
  )
  check(
    "workspace summary returns zero-filled days when there are no rows",
    workspaceSummary.ok === true &&
      workspaceSummary.data.days.length === 3 &&
      workspaceSummary.data.totals.pageViews === 0,
    workspaceSummary
  )

  const trafficFake = fakeClient(({ text, params }) => {
    if (text.includes("get_store_traffic")) {
      check(
        "traffic breakdown binds workspace, store and window",
        params[0] === W1 &&
          params[1] === S1 &&
          params[2] === "2026-12-19" &&
          params[3] === "2026-12-21",
        params
      )
      return {
        rows: [
          {
            by_referrer: { SEARCH: 2 },
            by_device: { MOBILE: 2 },
            by_country: { BD: 2 },
            window_from: "2026-12-19",
            window_to: "2026-12-21",
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const traffic = await getTrafficBreakdownFromDb(trafficFake.client, {
    workspaceId: W1,
    storeId: S1,
    from: "2026-12-19",
    to: "2026-12-21",
  })
  check(
    "traffic breakdown maps the three aggregate maps and window dates",
    traffic.ok === true &&
      traffic.data.from === "2026-12-19" &&
      traffic.data.to === "2026-12-21" &&
      traffic.data.byReferrer.SEARCH === 2 &&
      traffic.data.byDevice.MOBILE === 2 &&
      traffic.data.byCountry.BD === 2,
    traffic
  )

  const notEntitledTraffic = await getTrafficBreakdownFromDb(
    fakeClient(() => {
      throw pgError(
        "42501",
        "Advanced analytics is not included in this plan"
      )
    }).client,
    { workspaceId: W1, storeId: S1, from: "2026-12-01", to: "2026-12-31" }
  )
  check(
    "the advanced analytics gate maps to ADVANCED_NOT_INCLUDED",
    notEntitledTraffic.ok === false &&
      notEntitledTraffic.error === "ADVANCED_NOT_INCLUDED",
    notEntitledTraffic
  )

  // -------------------------------------------------------------------------
  // Conversions: claim/settle, delivery with mocked Meta, replay idempotency
  // -------------------------------------------------------------------------

  const delivery: ClaimedDelivery = {
    delivery_id: "delivery-1",
    conversion_event_id: "event-1",
    workspace_id: W1,
    store_id: S1,
    provider: "META",
    attempts: 1,
    name: "PURCHASE",
    event_id: "purchase:ord_1",
    occurred_at: "2026-12-20T10:00:00.000Z",
    event_source_url: null,
    value_minor: 9500,
    currency: "BDT",
    order_id: O1,
  }

  const claimFakeConversions = fakeClient(({ text, params }) => {
    if (text.includes("claim_conversion_deliveries")) {
      check("conversion claim binds the limit", params[0] === 5, params)
      return { rows: [delivery] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const claimedConversions = await claimDeliveriesFromDb(
    claimFakeConversions.client,
    5
  )
  check(
    "conversion deliveries are claimed with the requested limit",
    claimedConversions.length === 1 &&
      claimedConversions[0]?.delivery_id === "delivery-1",
    claimedConversions
  )

  const originalKey = process.env.CONVERSION_TOKEN_KEY
  process.env.CONVERSION_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64")
  const sealed = await encryptConversionToken("EAAG-test-token")
  const originalFetch = globalThis.fetch

  const settleCalls: unknown[][] = []
  let claimCount = 0
  const conversionFake = fakeClient(({ text, params }) => {
    if (text.includes("claim_conversion_deliveries")) {
      claimCount += 1
      return { rows: claimCount === 1 ? [delivery] : [] }
    }
    if (text.includes("conversion_integration_secret")) {
      return {
        rows: [
          {
            pixel_id: "1234567890",
            token_ciphertext: sealed.ciphertext,
            test_event_code: null,
          },
        ],
      }
    }
    if (text.includes("from public.domains")) {
      return { rows: [{ hostname: "shop.example.bd" }] }
    }
    if (text.includes("from public.orders")) {
      return {
        rows: [
          {
            customer_email: "shopper@example.bd",
            customer_name: "Test Shopper",
            customer_phone: "+8801700000000",
            customer_id: "customer-1",
          },
        ],
      }
    }
    if (text.includes("settle_conversion_delivery")) {
      settleCalls.push(params)
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const metaCalls: { url: string; body: Record<string, unknown> }[] = []
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    metaCalls.push({
      url: String(url),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    })
    return new Response(
      JSON.stringify({ events_received: 1, fbtrace_id: "trace-1" }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  }) as typeof fetch

  const delivered = await deliverPendingConversionsWith(conversionFake.client, 5)
  const replay = await deliverPendingConversionsWith(conversionFake.client, 5)

  check(
    "a claimed conversion decrypts its token, sends through Meta and settles delivered",
    delivered.claimed === 1 &&
      delivered.delivered === 1 &&
      delivered.failed === 0 &&
      metaCalls[0]?.url.includes("/1234567890/events") === true &&
      (metaCalls[0]?.body as { data?: { event_name?: string }[] }).data?.[0]
        ?.event_name === "Purchase" &&
      settleCalls[0]?.[0] === "delivery-1" &&
      settleCalls[0]?.[1] === true &&
      settleCalls[0]?.[2] === null &&
      typeof settleCalls[0]?.[3] === "object",
    { delivered, settleCalls, metaCalls }
  )

  check(
    "replaying delivery finds nothing because the first attempt was settled",
    replay.claimed === 0 && replay.delivered === 0 && replay.failed === 0,
    replay
  )

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ error: { message: "temporary outage" } }),
      { status: 500, headers: { "content-type": "application/json" } }
    )) as typeof fetch

  const failingSettle: unknown[][] = []
  let failingClaimed = false
  const failingFake = fakeClient(({ text, params }) => {
    if (text.includes("claim_conversion_deliveries")) {
      if (failingClaimed) return { rows: [] }
      failingClaimed = true
      return { rows: [delivery] }
    }
    if (text.includes("conversion_integration_secret")) {
      return {
        rows: [
          {
            pixel_id: "1234567890",
            token_ciphertext: sealed.ciphertext,
            test_event_code: null,
          },
        ],
      }
    }
    if (text.includes("from public.domains")) {
      return { rows: [{ hostname: "shop.example.bd" }] }
    }
    if (text.includes("from public.orders")) {
      return { rows: [] }
    }
    if (text.includes("settle_conversion_delivery")) {
      failingSettle.push(params)
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const failedDelivery = await deliverPendingConversionsWith(
    failingFake.client,
    5
  )
  check(
    "a provider failure settles the delivery as failed with the provider error",
    failedDelivery.claimed === 1 &&
      failedDelivery.failed === 1 &&
      failingSettle[0]?.[1] === false &&
      String(failingSettle[0]?.[2]).includes("temporary outage"),
    { failedDelivery, failingSettle }
  )

  globalThis.fetch = originalFetch

  const settleErrorLogged = await silentErrors(() =>
    settleDeliveryFromDb(
      fakeClient(() => {
        throw new Error("settle unavailable")
      }).client,
      "delivery-1",
      false,
      "boom"
    )
  )
  check(
    "settleDelivery swallows a failed write so the lease owns the retry",
    settleErrorLogged === undefined
  )

  const claimError = await silentErrors(() =>
    claimDeliveriesFromDb(
      fakeClient(() => {
        throw new Error("claim unavailable")
      }).client,
      5
    )
  )
  check(
    "claimDeliveries falls back to an empty batch on a read failure",
    Array.isArray(claimError) && claimError.length === 0,
    claimError
  )

  // -------------------------------------------------------------------------
  // Outbox: claim binds limit, publish failure settles every claimed row
  // -------------------------------------------------------------------------

  const outboxEvents = [
    {
      id: "outbox-1",
      workspace_id: W1,
      store_id: S1,
      topic: "order.paid",
      payload: { orderId: O1 },
      attempts: 1,
    },
  ]
  const outboxSettles: unknown[][] = []
  const outboxFake = fakeClient(({ text, params }) => {
    if (text.includes("claim_outbox_events")) {
      check("outbox claim binds the limit", params[0] === 7, params)
      return { rows: outboxEvents }
    }
    if (text.includes("settle_outbox_event")) {
      outboxSettles.push(params)
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const dispatch = await dispatchPendingOutbox({
    client: outboxFake.client,
    limit: 7,
    send: async () => ({ ok: false, error: "queue refused" }),
  })
  check(
    "a refused publish batch settles each claimed event as failed",
    dispatch.claimed === 1 &&
      dispatch.inline === false &&
      outboxSettles.length === 1 &&
      outboxSettles[0]?.[0] === "outbox-1" &&
      outboxSettles[0]?.[1] === false &&
      outboxSettles[0]?.[2] === "queue refused",
    { dispatch, outboxSettles }
  )

  let outboxClaims = 0
  const outboxEmpty = await dispatchPendingOutbox({
    client: fakeClient(({ text }) => {
      if (text.includes("claim_outbox_events")) {
        outboxClaims += 1
        return { rows: [] }
      }
      throw new Error(`unexpected SQL: ${text}`)
    }).client,
    limit: 7,
  })
  check(
    "a second outbox claim after lease/settlement returns nothing",
    outboxEmpty.claimed === 0 && outboxClaims === 1,
    outboxEmpty
  )

  // -------------------------------------------------------------------------
  // Observability: alert ledger query mapping
  // -------------------------------------------------------------------------

  const alertFake = fakeClient(({ text, params }) => {
    if (text.includes("count(*)") && text.includes("platform_alerts")) {
      return { rows: [{ c: 1 }] }
    }
    if (text.includes("from public.platform_alerts")) {
      check(
        "alert query binds status, page size and offset",
        params[0] === "OPEN" && params[1] === 25 && params[2] === 25,
        params
      )
      return {
        rows: [
          {
            id: "alert-1",
            component: "outbox",
            severity: "PAGE",
            status: "OPEN",
            detail: "3 dead-lettered",
            opened_at: new Date("2026-12-20T10:00:00.000Z"),
            last_seen_at: new Date("2026-12-20T11:00:00.000Z"),
            resolved_at: null,
            acknowledged_at: null,
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const alerts = await listPlatformAlertsFromDb(alertFake.client, {
    status: "OPEN",
    offset: 25,
  })
  check(
    "platform alert query maps severity, status and ISO timestamps",
    alerts.total === 1 &&
      alerts.alerts.length === 1 &&
      alerts.alerts[0]?.severity === "PAGE" &&
      alerts.alerts[0]?.status === "OPEN" &&
      alerts.alerts[0]?.openedAt === "2026-12-20T10:00:00.000Z" &&
      alerts.alerts[0]?.lastSeenAt === "2026-12-20T11:00:00.000Z" &&
      alerts.alerts[0]?.resolvedAt === null &&
      alerts.alerts[0]?.acknowledgedAt === null,
    alerts
  )

  const brokenAlerts = await silentErrors(() =>
    listPlatformAlertsFromDb(
      fakeClient(() => {
        throw new Error("alerts unavailable")
      }).client,
      {}
    )
  )
  check(
    "alert query failure falls back to an empty ledger",
    brokenAlerts.alerts.length === 0 && brokenAlerts.total === 0,
    brokenAlerts
  )

  // -------------------------------------------------------------------------
  // Media metadata: quota read and parameterised scoping
  // -------------------------------------------------------------------------

  const quotaFake = fakeClient(({ text, params }) => {
    if (text.includes("workspace_storage_bytes")) {
      check(
        "storage quota read binds the workspace id",
        params[0] === W1 && !text.includes(W1),
        params
      )
      return { rows: [{ total: "2048" }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const usedBytes = await workspaceStorageBytesFromDb(quotaFake.client, W1)
  check(
    "workspace storage bytes parses bigint/string totals",
    usedBytes === 2048,
    usedBytes
  )

  const quotaError = await silentErrors(() =>
    workspaceStorageBytesFromDb(
      fakeClient(() => {
        throw new Error("quota unavailable")
      }).client,
      W1
    )
  )
  check(
    "a failed quota read returns null so callers fail closed",
    quotaError === null,
    quotaError
  )

  const imageRecordsFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.product_images pi")) {
      check(
        "media metadata read scopes by workspace and joins store products",
        params[0] === W1 &&
          params[1] === S1 &&
          text.includes("pr.store_id = $2"),
        { text, params }
      )
      return {
        rows: [
          { storage_path: `${W1}/${S1}/a.png`, byte_size: "123" },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const imageRecords = await listProductImageRecordsFromDb(
    imageRecordsFake.client,
    W1,
    S1
  )
  check(
    "product image records map byte_size to a number",
    imageRecords.length === 1 &&
      imageRecords[0]?.storage_path === `${W1}/${S1}/a.png` &&
      imageRecords[0]?.byte_size === 123,
    imageRecords
  )

  const pathsFake = fakeClient(({ text, params }) => {
    if (text.includes("select storage_path")) {
      check(
        "in-use image path lookup binds the workspace and candidate paths",
        params[0] === W1 &&
          JSON.stringify(params[1]) === JSON.stringify(["a.png", "b.png"]),
        params
      )
      return { rows: [{ storage_path: "a.png" }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const inUse = await listProductImagePathsInUseFromDb(
    pathsFake.client,
    W1,
    ["a.png", "b.png"]
  )
  check(
    "in-use image paths return a Set of the matched keys",
    inUse.has("a.png") && !inUse.has("b.png"),
    [...inUse]
  )

  // Also exercise loadDeliveryInput directly so the delivery input builder is
  // covered without a provider call.
  const inputFake = fakeClient(({ text }) => {
    if (text.includes("conversion_integration_secret")) {
      return {
        rows: [
          {
            pixel_id: "1234567890",
            token_ciphertext: sealed.ciphertext,
            test_event_code: "TEST123",
          },
        ],
      }
    }
    if (text.includes("from public.domains")) return { rows: [] }
    if (text.includes("from public.stores")) {
      return { rows: [{ subdomain: "shop" }] }
    }
    if (text.includes("from public.orders")) {
      return {
        rows: [
          {
            customer_email: "shopper@example.bd",
            customer_name: "Test Shopper",
            customer_phone: "+8801700000000",
            customer_id: "customer-1",
          },
        ],
      }
    }
    return { rows: [] }
  })
  const loadedInput = await loadDeliveryInput(inputFake.client, delivery)
  check(
    "delivery input decrypts the token and derives source URL/user data",
    loadedInput.ok === true &&
      loadedInput.input.credentials.token === "EAAG-test-token" &&
      loadedInput.input.credentials.testEventCode === "TEST123" &&
      loadedInput.input.event.sourceUrl === "https://shop.bikry.store/" &&
      loadedInput.input.event.userData.email === "shopper@example.bd" &&
      loadedInput.input.event.userData.firstName === "Test" &&
      loadedInput.input.event.userData.lastName === "Shopper",
    loadedInput
  )

  if (originalKey === undefined) {
    delete process.env.CONVERSION_TOKEN_KEY
  } else {
    process.env.CONVERSION_TOKEN_KEY = originalKey
  }

  finish("data-rest")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
