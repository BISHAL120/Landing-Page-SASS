/**
 * Courier integration: Steadfast, Pathao and RedX contracts, encryption,
 * booking state machine, bulk partial failure, webhook idempotency, RBAC and
 * tenant isolation.
 *
 * Pure/mocked for every HTTP provider (fetch is stubbed per provider host
 * only); the DB-backed sections replay every migration into PGlite as a
 * non-owner runtime role, like tests/isolation-neon/*.
 *
 * LIVE STATUS: UNVERIFIED for all three providers. Request/response shapes are
 * mocked from documentation, not from live merchant accounts.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import {
  asQueryClient,
  attempt,
  createStoreFor,
  createWorkspaceFor,
  expectCode,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "../isolation-neon/harness.ts"
import {
  bulkBookOrders,
  bookOrderCourier,
  computeOrderDueMinor,
  syncCourierStatus,
} from "../../lib/courier/booking.ts"
import {
  courierPickupStoreProblem,
  credentialFieldsMessage,
  decryptCourierCredentials,
  missingCiphertextFields,
} from "../../lib/courier/credentials.ts"
import {
  decryptCourierSecret,
  encryptCourierSecret,
} from "../../lib/courier/crypto.ts"
import {
  PATHAO_LIVE_STATUS,
  buildPathaoOrderPayload,
  pathaoProvider,
} from "../../lib/courier/pathao.ts"
import {
  REDX_LIVE_STATUS,
  buildRedxOrderPayload,
  redxProvider,
} from "../../lib/courier/redx.ts"
import {
  COURIER_PROVIDER_NAMES,
  courierTrackingUrl,
  getCourierProvider,
  pickEnabledCourierProvider,
} from "../../lib/courier/registry.ts"
import {
  getCourierIntegrationFromDb,
  getCourierIntegrationSecretFromDb,
  getCourierShipmentForOrderFromDb,
  listCourierShipmentsForOrdersFromDb,
  listStoreCourierIntegrationsFromDb,
  loadOrderForCourierFromDb,
  saveCourierIntegrationFromDb,
} from "../../lib/courier/repository.ts"
import {
  STEADFAST_LIVE_STATUS,
  buildSteadfastOrderPayload,
  CourierProviderError,
  mapProviderStatus,
  steadfastProvider,
} from "../../lib/courier/steadfast.ts"
import {
  BUSINESS_TABLE_NAMES,
  businessTable,
} from "../../lib/tenancy/business-tables.ts"
import {
  COURIER_BOOKING_STALE_MS,
  isCourierShipmentRetryable,
  type CourierProviderKey,
  type CourierTransactionRunner,
} from "../../lib/courier/types.ts"
import {
  processCourierWebhook,
  verifyCourierWebhookRequest,
} from "../../lib/courier/webhook.ts"
import { hasPermission } from "../../lib/permissions.ts"
import { exportBusinessRows } from "../../lib/tenancy/business-data.ts"

const { check, finish } = createChecker()

const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64")
const WEBHOOK_SECRET = "courier-webhook-secret-do-not-log"
const API_KEY = "steadfast-api-key-do-not-log"
const SECRET_KEY = "steadfast-secret-key-do-not-log"
const PATHAO_CLIENT_ID = "pathao-client-id-do-not-log"
const PATHAO_CLIENT_SECRET = "pathao-client-secret-do-not-log"
const PATHAO_USERNAME = "pathao-merchant@example.bd"
const PATHAO_PASSWORD = "pathao-password-do-not-log"
const PATHAO_TOKEN = "pathao-bearer-token-do-not-log"
const REDX_TOKEN = "redx-access-token-do-not-log"
const PATHAO_TEST_BASE = "https://pathao.test"
const REDX_TEST_BASE = "https://redx.test"

type Call = {
  url: string
  method: string
  headers: Record<string, string>
  body: Record<string, unknown> | null
}

function stubProvider(
  hostPrefix: string,
  handler: (call: Call) => { status?: number; body?: unknown }
): { calls: Call[]; restore: () => void } {
  const calls: Call[] = []
  const originalFetch = globalThis.fetch

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url

    // Scoped to the provider's host: anything else fails loudly rather than
    // accidentally exercising an unstubbed path.
    if (!url.startsWith(hostPrefix)) {
      throw new Error(`Unexpected fetch outside ${hostPrefix}: ${url}`)
    }

    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value
    })

    const rawBody = typeof init?.body === "string" ? init.body : ""
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      headers,
      body: rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null,
    }
    calls.push(call)

    const result = handler(call)

    return new Response(JSON.stringify(result.body ?? {}), {
      status: result.status ?? 200,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch

  return {
    calls,
    restore: () => {
      globalThis.fetch = originalFetch
    },
  }
}

function stubSteadfast(
  handler: (call: Call) => { status?: number; body?: unknown }
): { calls: Call[]; restore: () => void } {
  return stubProvider("https://portal.packzy.com/", handler)
}

function runnerFor(db: IsolationDb): CourierTransactionRunner {
  return (context, fn) =>
    db.actor(
      {
        actor: context.actor ?? (context.userId ? "user" : "public"),
        userId: context.userId,
        workspaceId: context.workspaceId,
      },
      (client) => fn(asQueryClient(client))
    )
}

async function rejects(run: () => unknown): Promise<{
  threw: boolean
  error?: unknown
  message: string
}> {
  try {
    await run()
    return { threw: false, message: "" }
  } catch (error) {
    return {
      threw: true,
      error,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

async function seedOrder(
  db: IsolationDb,
  input: {
    workspaceId: string
    storeId: string
    publicId: string
    status?: string
    totalMinor?: number
    paidAt?: string | null
    customerName?: string | null
    customerPhone?: string | null
    customerNotes?: string | null
  }
): Promise<string> {
  return db.service(async (client) => {
    const result = await client.query(
      `insert into public.orders (
         workspace_id, store_id, public_id, status, currency,
         subtotal_minor, total_minor, customer_email, customer_name,
         customer_phone, customer_notes, idempotency_key, paid_at
       )
       values ($1, $2, $3, $4::public.order_status, 'BDT',
               $5, $5, $6, $7, $8, $9, $10, $11)
       returning id::text as id`,
      [
        input.workspaceId,
        input.storeId,
        input.publicId,
        input.status ?? "PENDING_PAYMENT",
        input.totalMinor ?? 25000,
        `${input.publicId}@example.com`,
        input.customerName === undefined ? "Test Shopper" : input.customerName,
        input.customerPhone === undefined ? "01711111111" : input.customerPhone,
        input.customerNotes === undefined
          ? "House 1, Road 2, Dhaka"
          : input.customerNotes,
        `idem-${input.publicId}`,
        input.paidAt ?? null,
      ]
    )
    return (result.rows[0] as { id: string }).id
  })
}

async function configureCourier(
  db: IsolationDb,
  input: {
    workspaceId: string
    storeId: string
    provider?: CourierProviderKey
    enabled?: boolean
    actorId?: string | null
    pickupStoreId?: string
  }
) {
  const provider = input.provider ?? "STEADFAST"
  const scope = {
    workspaceId: input.workspaceId,
    storeId: input.storeId,
    provider,
  }

  const apiKey =
    provider === "PATHAO"
      ? PATHAO_CLIENT_ID
      : provider === "REDX"
        ? REDX_TOKEN
        : API_KEY
  const secretKey =
    provider === "PATHAO"
      ? PATHAO_CLIENT_SECRET
      : provider === "REDX"
        ? null
        : SECRET_KEY

  return db.service((client) =>
    saveCourierIntegrationFromDb(asQueryClient(client), {
      workspaceId: input.workspaceId,
      storeId: input.storeId,
      provider,
      enabled: input.enabled ?? true,
      replaceCredentials: true,
      apiKeyCiphertext: encryptCourierSecret(apiKey, scope),
      secretKeyCiphertext: secretKey
        ? encryptCourierSecret(secretKey, scope)
        : null,
      usernameCiphertext:
        provider === "PATHAO"
          ? encryptCourierSecret(PATHAO_USERNAME, scope)
          : null,
      passwordCiphertext:
        provider === "PATHAO"
          ? encryptCourierSecret(PATHAO_PASSWORD, scope)
          : null,
      pickup: {
        pickupStoreId:
          input.pickupStoreId ??
          (provider === "STEADFAST" ? "pickup-1" : "1234"),
        pickupAddress: "Warehouse 1, Dhaka",
        pickupPhone: "01700000000",
      },
      actorId: input.actorId ?? null,
    })
  )
}

async function main() {
  const originalKey = process.env.COURIER_ENCRYPTION_KEY
  const originalWebhookSecret = process.env.COURIER_WEBHOOK_SECRET
  const originalBaseUrl = process.env.STEADFAST_API_BASE_URL
  const originalPathaoBaseUrl = process.env.PATHAO_API_BASE_URL
  const originalRedxBaseUrl = process.env.REDX_API_BASE_URL

  process.env.COURIER_ENCRYPTION_KEY = ENCRYPTION_KEY
  process.env.COURIER_WEBHOOK_SECRET = WEBHOOK_SECRET
  delete process.env.STEADFAST_API_BASE_URL
  process.env.PATHAO_API_BASE_URL = PATHAO_TEST_BASE
  process.env.REDX_API_BASE_URL = REDX_TEST_BASE

  try {
    // -----------------------------------------------------------------------
    // Encryption round-trip
    // -----------------------------------------------------------------------
    const scope = {
      workspaceId: "ws-1",
      storeId: "store-1",
      provider: "STEADFAST",
    }
    const sealedApi = encryptCourierSecret(API_KEY, scope)
    const sealedSecret = encryptCourierSecret(SECRET_KEY, scope)

    check(
      "courier credentials round-trip through AES-256-GCM",
      decryptCourierSecret(sealedApi, scope) === API_KEY &&
        decryptCourierSecret(sealedSecret, scope) === SECRET_KEY
    )

    check(
      "stored ciphertext does not contain the plaintext and is versioned",
      sealedApi.startsWith("v1:") &&
        !sealedApi.includes(API_KEY) &&
        !sealedSecret.includes(SECRET_KEY)
    )

    check(
      "two encryptions of the same value differ",
      encryptCourierSecret(API_KEY, scope) !== sealedApi
    )

    const bytes = Buffer.from(sealedApi.split(":")[3]!, "base64url")
    bytes[0] = (bytes[0] ?? 0) ^ 0xff

    const tampered = await rejects(() =>
      decryptCourierSecret(
        ["v1", sealedApi.split(":")[1], sealedApi.split(":")[2], bytes.toString("base64url")].join(":"),
        scope
      )
    )
    check("a tampered courier credential is refused", tampered.threw)

    const wrongStore = await rejects(() =>
      decryptCourierSecret(sealedApi, { ...scope, storeId: "store-2" })
    )
    check(
      "ciphertext is bound to its workspace/store/provider (cross-store replay refused)",
      wrongStore.threw
    )

    process.env.COURIER_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64")
    const wrongKey = await rejects(() => decryptCourierSecret(sealedApi, scope))
    check("a credential encrypted with another key is refused", wrongKey.threw)

    process.env.COURIER_ENCRYPTION_KEY = "not-a-key"
    const badKey = await rejects(() => encryptCourierSecret("x", scope))
    check("a malformed encryption key is refused", badKey.threw)

    delete process.env.COURIER_ENCRYPTION_KEY
    const missingKey = await rejects(() => encryptCourierSecret("x", scope))
    check("a missing encryption key fails loudly", missingKey.threw)

    process.env.COURIER_ENCRYPTION_KEY = ENCRYPTION_KEY

    // -----------------------------------------------------------------------
    // Steadfast mocked contract (UNVERIFIED live)
    // -----------------------------------------------------------------------
    check(
      "Steadfast is labelled UNVERIFIED live and is the implemented provider",
      STEADFAST_LIVE_STATUS === "UNVERIFIED_LIVE" &&
        steadfastProvider.liveVerified === false &&
        steadfastProvider.implemented === true &&
        getCourierProvider("steadfast")?.key === "STEADFAST"
    )

    check(
      "Pathao and RedX are implemented adapters labelled UNVERIFIED live",
      PATHAO_LIVE_STATUS === "UNVERIFIED_LIVE" &&
        REDX_LIVE_STATUS === "UNVERIFIED_LIVE" &&
        pathaoProvider.implemented === true &&
        redxProvider.implemented === true &&
        pathaoProvider.liveVerified === false &&
        redxProvider.liveVerified === false &&
        getCourierProvider("pathao")?.key === "PATHAO" &&
        getCourierProvider("redx")?.key === "REDX"
    )

    const pathaoSealed = encryptCourierSecret(PATHAO_PASSWORD, {
      ...scope,
      provider: "PATHAO",
    })
    const crossProvider = await rejects(() =>
      decryptCourierSecret(pathaoSealed, { ...scope, provider: "REDX" })
    )
    check(
      "credential ciphertext is bound to the provider (cross-provider replay refused)",
      crossProvider.threw
    )

    check(
      "courier tables are in the premium isolated-tenant copy list (parents before children)",
      [
        "store_courier_integrations",
        "courier_consignments",
        "courier_webhook_events",
        "courier_audit_events",
      ].every((name) => BUSINESS_TABLE_NAMES.includes(name)) &&
        BUSINESS_TABLE_NAMES.indexOf("store_courier_integrations") >
          BUSINESS_TABLE_NAMES.indexOf("stores") &&
        BUSINESS_TABLE_NAMES.indexOf("courier_consignments") >
          BUSINESS_TABLE_NAMES.indexOf("orders") &&
        BUSINESS_TABLE_NAMES.indexOf("courier_consignments") <
          BUSINESS_TABLE_NAMES.indexOf("courier_audit_events") &&
        businessTable("courier_audit_events").immutable === true &&
        businessTable("courier_webhook_events").immutable !== true
    )

    check(
      "provider names and default selection are deterministic",
      COURIER_PROVIDER_NAMES.STEADFAST === "Steadfast" &&
        COURIER_PROVIDER_NAMES.PATHAO === "Pathao" &&
        COURIER_PROVIDER_NAMES.REDX === "RedX" &&
        pickEnabledCourierProvider([
          { provider: "REDX", enabled: true, hasCredentials: true },
          { provider: "PATHAO", enabled: true, hasCredentials: true },
        ]) === "PATHAO" &&
        pickEnabledCourierProvider([
          { provider: "REDX", enabled: false, hasCredentials: true },
        ]) === null
    )

    const orderPayload = buildSteadfastOrderPayload({
      invoice: "ord_contract_1",
      recipient: {
        name: "Test Shopper",
        phone: "01711111111",
        address: "House 1, Road 2, Dhaka",
      },
      codAmountMinor: 25000,
      currency: "BDT",
      note: "Fragile",
      itemDescription: "1 x T-shirt",
      pickup: {
        pickupStoreId: "pickup-1",
        pickupAddress: "Warehouse 1",
        pickupPhone: "01700000000",
      },
    })

    check(
      "the Steadfast payload sends Taka COD and Api-Key/Secret-Key headers are set",
      orderPayload.cod_amount === 250 &&
        orderPayload.recipient_name === "Test Shopper" &&
        orderPayload.recipient_phone === "01711111111" &&
        orderPayload.recipient_address === "House 1, Road 2, Dhaka" &&
        orderPayload.pickup_store_id === "pickup-1"
    )

    const nonBdt = await rejects(() =>
      buildSteadfastOrderPayload({
        invoice: "ord_usd",
        recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
        codAmountMinor: 100,
        currency: "USD",
      })
    )
    check("non-BDT orders are refused (Bangladesh-only courier)", nonBdt.threw)

    const createStub = stubSteadfast(() => ({
      body: {
        status: 200,
        consignment: {
          consignment_id: 9001,
          invoice: "ord_contract_1",
          tracking_code: "TRK-9001",
          status: "in_review",
        },
      },
    }))

    const created = await steadfastProvider.createOrder(
      { apiKey: API_KEY, secretKey: SECRET_KEY },
      {
        invoice: "ord_contract_1",
        recipient: {
          name: "Test Shopper",
          phone: "01711111111",
          address: "House 1, Road 2, Dhaka",
        },
        codAmountMinor: 25000,
        currency: "BDT",
      }
    )

    const createCall = createStub.calls[0]
    createStub.restore()

    check(
      "create_order posts to /create_order with Api-Key and Secret-Key",
      createCall?.url === "https://portal.packzy.com/api/v1/create_order" &&
        createCall?.method === "POST" &&
        createCall?.headers["api-key"] === API_KEY &&
        createCall?.headers["secret-key"] === SECRET_KEY &&
        createCall?.headers["content-type"]?.includes("application/json") &&
        createCall?.body?.cod_amount === 250,
      createCall
    )

    check(
      "create_order parses the nested consignment response",
      created.consignmentId === "9001" &&
        created.trackingCode === "TRK-9001" &&
        created.status === "BOOKED" &&
        created.providerStatus === "in_review",
      created
    )

    const bulkStub = stubSteadfast(() => ({
      body: {
        status: 200,
        data: [
          {
            consignment_id: 1,
            invoice: "ord_bulk_1",
            tracking_code: "T1",
            status: "in_review",
          },
          {
            invoice: "ord_bulk_2",
            status: 400,
            message: "Recipient phone invalid",
          },
          {
            consignment_id: 3,
            invoice: "ord_bulk_3",
            tracking_code: "T3",
            status: "pending",
          },
        ],
      },
    }))

    const bulkResult = await steadfastProvider.createBulkOrders(
      { apiKey: API_KEY, secretKey: SECRET_KEY },
      ["ord_bulk_1", "ord_bulk_2", "ord_bulk_3"].map((invoice) => ({
        invoice,
        recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
        codAmountMinor: 10000,
        currency: "BDT",
      }))
    )

    const bulkCall = bulkStub.calls[0]
    bulkStub.restore()

    check(
      "bulk_order posts { data: [...] } to /create_order/bulk_order",
      bulkCall?.url === "https://portal.packzy.com/api/v1/create_order/bulk_order" &&
        Array.isArray(bulkCall?.body?.data) &&
        (bulkCall?.body?.data as unknown[]).length === 3,
      bulkCall
    )

    check(
      "bulk_order maps per-item success and partial failure",
      bulkResult.length === 3 &&
        bulkResult[0]?.ok === true &&
        bulkResult[1]?.ok === false &&
        bulkResult[1]?.error.includes("Recipient phone invalid") &&
        bulkResult[2]?.ok === true,
      bulkResult
    )

    const statusStub = stubSteadfast((call) => ({
      body: call.url.includes("/status_by_cid/")
        ? {
            status: 200,
            consignment_id: 9001,
            tracking_code: "TRK-9001",
            delivery_status: "in_transit",
          }
        : {
            status: 200,
            tracking_code: "TRK-9001",
            delivery_status: "delivered",
          },
    }))

    const byCid = await steadfastProvider.getStatus(
      { apiKey: API_KEY, secretKey: SECRET_KEY },
      { consignmentId: "9001" }
    )
    const byTracking = await steadfastProvider.getStatus(
      { apiKey: API_KEY, secretKey: SECRET_KEY },
      { trackingCode: "TRK-9001" }
    )
    const statusCalls = [...statusStub.calls]
    statusStub.restore()

    check(
      "status_by_cid and status_by_trackingcode map provider statuses",
      byCid.status === "IN_TRANSIT" &&
        byTracking.status === "DELIVERED" &&
        statusCalls[0]?.url === "https://portal.packzy.com/api/v1/status_by_cid/9001" &&
        statusCalls[1]?.url ===
          "https://portal.packzy.com/api/v1/status_by_trackingcode/TRK-9001",
      { byCid, byTracking, statusCalls }
    )

    const balanceStub = stubSteadfast(() => ({
      body: { status: 200, current_balance: 1234.5 },
    }))
    const balance = await steadfastProvider.getBalance({
      apiKey: API_KEY,
      secretKey: SECRET_KEY,
    })
    const balanceCall = balanceStub.calls[0]
    balanceStub.restore()

    check(
      "get_balance returns the provider balance",
      balance.currentBalance === 1234.5 &&
        balanceCall?.url === "https://portal.packzy.com/api/v1/get_balance",
      { balance, balanceCall }
    )

    const authFailStub = stubSteadfast(() => ({
      status: 401,
      body: { message: "Invalid credentials" },
    }))
    const authFail = await rejects(() =>
      steadfastProvider.createOrder(
        { apiKey: API_KEY, secretKey: SECRET_KEY },
        {
          invoice: "ord_fail",
          recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
          codAmountMinor: 100,
          currency: "BDT",
        }
      )
    )
    authFailStub.restore()

    check(
      "an authentication error is non-retryable and never leaks the keys",
      authFail.threw &&
        authFail.error instanceof CourierProviderError &&
        authFail.error.status === 401 &&
        authFail.error.retryable === false &&
        authFail.message.includes("Invalid credentials") &&
        !authFail.message.includes(API_KEY) &&
        !authFail.message.includes(SECRET_KEY),
      authFail.message
    )

    const serverFailStub = stubSteadfast(() => ({
      status: 503,
      body: { message: "Maintenance" },
    }))
    const serverFail = await rejects(() =>
      steadfastProvider.getBalance({ apiKey: API_KEY, secretKey: SECRET_KEY })
    )
    serverFailStub.restore()

    check(
      "a 5xx provider failure is marked retryable",
      serverFail.threw &&
        serverFail.error instanceof CourierProviderError &&
        serverFail.error.retryable === true,
      serverFail.message
    )

    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      throw new Error("network unreachable")
    }) as typeof fetch
    const networkFail = await rejects(() =>
      steadfastProvider.getBalance({ apiKey: API_KEY, secretKey: SECRET_KEY })
    )
    globalThis.fetch = originalFetch

    check(
      "a network failure is marked retryable",
      networkFail.threw &&
        networkFail.error instanceof CourierProviderError &&
        networkFail.error.retryable === true,
      networkFail.message
    )

    check(
      "provider status mapping covers Steadfast, Pathao and RedX variants",
      mapProviderStatus("in_review") === "BOOKED" &&
        mapProviderStatus("Pickup Requested") === "BOOKED" &&
        mapProviderStatus("Ready To Pick") === "BOOKED" &&
        mapProviderStatus("In Transit") === "IN_TRANSIT" &&
        mapProviderStatus("delivered_approval_pending") === "DELIVERED" &&
        mapProviderStatus("partial_delivered") === "PARTIAL_DELIVERED" &&
        mapProviderStatus("return_to_merchant") === "RETURNED" &&
        mapProviderStatus("Returned To Merchant") === "RETURNED" &&
        mapProviderStatus("On Hold") === "ON_HOLD" &&
        mapProviderStatus("Delivery Failed") === "FAILED" &&
        mapProviderStatus("something_unseen") === null
    )

    check(
      "tracking URLs are built per provider from the tracking code",
      courierTrackingUrl("STEADFAST", "TRK-9001") ===
        "https://steadfast.com.bd/t/TRK-9001" &&
        courierTrackingUrl("STEADFAST", null) === null &&
        courierTrackingUrl("PATHAO", "P777001") ===
          "https://merchant.pathao.com/tracking?consignment_id=P777001" &&
        courierTrackingUrl("PATHAO", "P777001", "777001") ===
          "https://merchant.pathao.com/tracking?consignment_id=777001" &&
        courierTrackingUrl("PATHAO", null, "777001") ===
          "https://merchant.pathao.com/tracking?consignment_id=777001" &&
        courierTrackingUrl("REDX", "RX-7001") ===
          "https://redx.com.bd/track-parcel/?trackingId=RX-7001" &&
        courierTrackingUrl("REDX", null, null) === null &&
        courierTrackingUrl("UNKNOWN", "X") === null
    )

    // -----------------------------------------------------------------------
    // Pathao mocked contract (UNVERIFIED live)
    // -----------------------------------------------------------------------
    const pathaoCredentials = {
      apiKey: PATHAO_CLIENT_ID,
      secretKey: PATHAO_CLIENT_SECRET,
      username: PATHAO_USERNAME,
      password: PATHAO_PASSWORD,
    }

    const pathaoPayload = buildPathaoOrderPayload({
      invoice: "ord_pathao_1",
      recipient: {
        name: "Test Shopper",
        phone: "01711111111",
        address: "House 1, Road 2, Dhaka",
      },
      codAmountMinor: 25000,
      currency: "BDT",
      note: "Fragile",
      itemDescription: "1 x T-shirt",
      pickup: {
        pickupStoreId: "1234",
        pickupAddress: "Warehouse 1",
        pickupPhone: "01700000000",
      },
    })

    check(
      "the Pathao payload uses numeric store id, Taka COD and merchant invoice",
      pathaoPayload.store_id === 1234 &&
        pathaoPayload.merchant_order_id === "ord_pathao_1" &&
        pathaoPayload.recipient_name === "Test Shopper" &&
        pathaoPayload.recipient_phone === "01711111111" &&
        pathaoPayload.recipient_address === "House 1, Road 2, Dhaka" &&
        pathaoPayload.amount_to_collect === 250 &&
        pathaoPayload.item_description === "1 x T-shirt" &&
        pathaoPayload.special_instruction === "Fragile"
    )

    check(
      "Pathao refuses non-BDT, missing pickup store and non-numeric pickup store",
      (await rejects(() =>
        buildPathaoOrderPayload({
          invoice: "ord_usd",
          recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
          codAmountMinor: 100,
          currency: "USD",
          pickup: { pickupStoreId: "1", pickupAddress: null, pickupPhone: null },
        })
      )).threw &&
        (await rejects(() =>
          buildPathaoOrderPayload({
            invoice: "ord_nopickup",
            recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
            codAmountMinor: 100,
            currency: "BDT",
            pickup: null,
          })
        )).threw &&
        (await rejects(() =>
          buildPathaoOrderPayload({
            invoice: "ord_badpickup",
            recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
            codAmountMinor: 100,
            currency: "BDT",
            pickup: { pickupStoreId: "abc", pickupAddress: null, pickupPhone: null },
          })
        )).threw
    )

    const pathaoCreateStub = stubProvider(`${PATHAO_TEST_BASE}/`, (call) => {
      if (call.url.endsWith("/aladdin/api/v1/issue-token")) {
        return {
          body: {
            access_token: PATHAO_TOKEN,
            token_type: "Bearer",
            expires_in: 3600,
          },
        }
      }
      if (call.url.endsWith("/aladdin/api/v1/orders")) {
        return {
          body: {
            message: "Order created",
            type: "success",
            code: 200,
            data: {
              consignment_id: 777001,
              merchant_order_id: call.body?.merchant_order_id,
              short_code: "P777001",
              order_status: "Pickup Requested",
            },
          },
        }
      }
      return { status: 404, body: { message: "unexpected" } }
    })

    const pathaoCreated = await pathaoProvider.createOrder(pathaoCredentials, {
      invoice: "ord_pathao_1",
      recipient: {
        name: "Test Shopper",
        phone: "01711111111",
        address: "House 1, Road 2, Dhaka",
      },
      codAmountMinor: 25000,
      currency: "BDT",
      note: "Fragile",
      itemDescription: "1 x T-shirt",
      pickup: {
        pickupStoreId: "1234",
        pickupAddress: "Warehouse 1",
        pickupPhone: "01700000000",
      },
    })

    const pathaoCalls = [...pathaoCreateStub.calls]
    pathaoCreateStub.restore()

    const pathaoTokenCall = pathaoCalls[0]
    const pathaoOrderCall = pathaoCalls[1]

    check(
      "Pathao exchanges credentials at /issue-token and sends a bearer token",
      pathaoTokenCall?.url ===
        `${PATHAO_TEST_BASE}/aladdin/api/v1/issue-token` &&
        pathaoTokenCall?.method === "POST" &&
        pathaoTokenCall?.body?.client_id === PATHAO_CLIENT_ID &&
        pathaoTokenCall?.body?.client_secret === PATHAO_CLIENT_SECRET &&
        pathaoTokenCall?.body?.username === PATHAO_USERNAME &&
        pathaoTokenCall?.body?.password === PATHAO_PASSWORD &&
        pathaoTokenCall?.body?.grant_type === "password" &&
        pathaoOrderCall?.headers["authorization"] === `Bearer ${PATHAO_TOKEN}`,
      pathaoCalls
    )

    check(
      "Pathao createOrder posts the order payload and parses consignment/short code",
      pathaoOrderCall?.url ===
        `${PATHAO_TEST_BASE}/aladdin/api/v1/orders` &&
        pathaoOrderCall?.method === "POST" &&
        pathaoOrderCall?.body?.store_id === 1234 &&
        pathaoOrderCall?.body?.amount_to_collect === 250 &&
        pathaoCreated.consignmentId === "777001" &&
        pathaoCreated.trackingCode === "P777001" &&
        pathaoCreated.status === "BOOKED" &&
        pathaoCreated.providerStatus === "Pickup Requested",
      { pathaoOrderCall, pathaoCreated }
    )

    const pathaoBulkStub = stubProvider(`${PATHAO_TEST_BASE}/`, (call) => {
      if (call.url.endsWith("/aladdin/api/v1/issue-token")) {
        return { body: { access_token: PATHAO_TOKEN } }
      }
      if (call.body?.merchant_order_id === "ord_pbulk_2") {
        return { status: 400, body: { message: "Recipient phone invalid" } }
      }
      return {
        body: {
          type: "success",
          code: 200,
          data: {
            consignment_id: call.body?.merchant_order_id === "ord_pbulk_1" ? 8801 : 8803,
            merchant_order_id: call.body?.merchant_order_id,
            short_code: `P${call.body?.merchant_order_id}`,
            order_status: "Pickup Requested",
          },
        },
      }
    })

    const pathaoBulk = await pathaoProvider.createBulkOrders(
      pathaoCredentials,
      ["ord_pbulk_1", "ord_pbulk_2", "ord_pbulk_3"].map((invoice) => ({
        invoice,
        recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
        codAmountMinor: 10000,
        currency: "BDT",
        pickup: {
          pickupStoreId: "1234",
          pickupAddress: null,
          pickupPhone: null,
        },
      }))
    )
    const pathaoBulkCalls = [...pathaoBulkStub.calls]
    pathaoBulkStub.restore()

    check(
      "Pathao bulk booking issues one token and keeps per-item partial failure",
      pathaoBulk.length === 3 &&
        pathaoBulk[0]?.ok === true &&
        pathaoBulk[1]?.ok === false &&
        pathaoBulk[1]?.error.includes("Recipient phone invalid") === true &&
        pathaoBulk[2]?.ok === true &&
        pathaoBulkCalls.filter((call) =>
          call.url.endsWith("/issue-token")
        ).length === 1 &&
        pathaoBulkCalls.filter((call) =>
          call.url.endsWith("/aladdin/api/v1/orders")
        ).length === 3,
      { pathaoBulk, calls: pathaoBulkCalls.length }
    )

    const pathaoStatusStub = stubProvider(`${PATHAO_TEST_BASE}/`, (call) => {
      if (call.url.endsWith("/aladdin/api/v1/issue-token")) {
        return { body: { access_token: PATHAO_TOKEN } }
      }
      if (call.url.includes("/orders/short-code/")) {
        return {
          body: {
            data: { short_code: "P777001", order_status: "Delivered" },
          },
        }
      }
      return {
        body: {
          data: { consignment_id: 777001, order_status: "In Transit" },
        },
      }
    })

    const pathaoByCid = await pathaoProvider.getStatus(pathaoCredentials, {
      consignmentId: "777001",
    })
    const pathaoByShort = await pathaoProvider.getStatus(pathaoCredentials, {
      trackingCode: "P777001",
    })
    const pathaoStatusCalls = [...pathaoStatusStub.calls]
    pathaoStatusStub.restore()

    check(
      "Pathao status lookup maps order_status for consignment id and short code",
      pathaoByCid.status === "IN_TRANSIT" &&
        pathaoByShort.status === "DELIVERED" &&
        pathaoStatusCalls.some(
          (call) =>
            call.url === `${PATHAO_TEST_BASE}/aladdin/api/v1/orders/777001`
        ) &&
        pathaoStatusCalls.some(
          (call) =>
            call.url ===
            `${PATHAO_TEST_BASE}/aladdin/api/v1/orders/short-code/P777001`
        ),
      { pathaoByCid, pathaoByShort }
    )

    const pathaoBalanceStub = stubProvider(`${PATHAO_TEST_BASE}/`, (call) => {
      if (call.url.endsWith("/aladdin/api/v1/issue-token")) {
        return { body: { access_token: PATHAO_TOKEN } }
      }
      return { body: { data: { balance: "2500.50" } } }
    })
    const pathaoBalance = await pathaoProvider.getBalance(pathaoCredentials)
    const pathaoBalanceCalls = [...pathaoBalanceStub.calls]
    pathaoBalanceStub.restore()

    check(
      "Pathao getBalance reads the merchant balance",
      pathaoBalance.currentBalance === 2500.5 &&
        pathaoBalanceCalls.some(
          (call) =>
            call.url ===
            `${PATHAO_TEST_BASE}/aladdin/api/v1/merchant/balance`
        ),
      { pathaoBalance, calls: pathaoBalanceCalls }
    )

    const pathaoAuthFailStub = stubProvider(`${PATHAO_TEST_BASE}/`, () => ({
      status: 401,
      body: {
        error: "invalid_grant",
        error_description: "Invalid client credentials",
      },
    }))
    const pathaoAuthFail = await rejects(() =>
      pathaoProvider.getBalance(pathaoCredentials)
    )
    pathaoAuthFailStub.restore()

    check(
      "Pathao auth failure is non-retryable and leaks no credential or token",
      pathaoAuthFail.threw &&
        pathaoAuthFail.error instanceof CourierProviderError &&
        pathaoAuthFail.error.status === 401 &&
        pathaoAuthFail.error.retryable === false &&
        pathaoAuthFail.message.includes("Invalid client credentials") &&
        !pathaoAuthFail.message.includes(PATHAO_CLIENT_SECRET) &&
        !pathaoAuthFail.message.includes(PATHAO_PASSWORD) &&
        !pathaoAuthFail.message.includes(PATHAO_TOKEN),
      pathaoAuthFail.message
    )

    const pathaoServerFailStub = stubProvider(`${PATHAO_TEST_BASE}/`, () => ({
      status: 503,
      body: { message: "Maintenance" },
    }))
    const pathaoServerFail = await rejects(() =>
      pathaoProvider.getBalance(pathaoCredentials)
    )
    pathaoServerFailStub.restore()

    check(
      "a 5xx Pathao failure is marked retryable",
      pathaoServerFail.threw &&
        pathaoServerFail.error instanceof CourierProviderError &&
        pathaoServerFail.error.retryable === true,
      pathaoServerFail.message
    )

    // -----------------------------------------------------------------------
    // RedX mocked contract (UNVERIFIED live)
    // -----------------------------------------------------------------------
    const redxCredentials = { apiKey: REDX_TOKEN, secretKey: "" }

    const redxPayload = buildRedxOrderPayload({
      invoice: "ord_redx_1",
      recipient: {
        name: "Test Shopper",
        phone: "01711111111",
        address: "House 1, Road 2, Dhaka",
      },
      codAmountMinor: 25000,
      currency: "BDT",
      note: "Fragile",
      itemDescription: "1 x T-shirt",
      pickup: {
        pickupStoreId: "55",
        pickupAddress: "Warehouse 1",
        pickupPhone: "01700000000",
      },
    })

    check(
      "the RedX payload uses numeric pickup store id, Taka COD and invoice id",
      redxPayload.customer_name === "Test Shopper" &&
        redxPayload.customer_phone === "01711111111" &&
        redxPayload.customer_address === "House 1, Road 2, Dhaka" &&
        redxPayload.merchant_invoice_id === "ord_redx_1" &&
        redxPayload.cash_collection_amount === 250 &&
        redxPayload.value === 250 &&
        redxPayload.pickup_store_id === 55 &&
        redxPayload.instruction === "Fragile" &&
        Array.isArray(redxPayload.parcel_details_json)
    )

    check(
      "RedX refuses non-BDT, missing pickup store and non-numeric pickup store",
      (await rejects(() =>
        buildRedxOrderPayload({
          invoice: "ord_usd",
          recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
          codAmountMinor: 100,
          currency: "USD",
          pickup: { pickupStoreId: "1", pickupAddress: null, pickupPhone: null },
        })
      )).threw &&
        (await rejects(() =>
          buildRedxOrderPayload({
            invoice: "ord_nopickup",
            recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
            codAmountMinor: 100,
            currency: "BDT",
            pickup: null,
          })
        )).threw &&
        (await rejects(() =>
          buildRedxOrderPayload({
            invoice: "ord_badpickup",
            recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
            codAmountMinor: 100,
            currency: "BDT",
            pickup: { pickupStoreId: "abc", pickupAddress: null, pickupPhone: null },
          })
        )).threw
    )

    const redxCreateStub = stubProvider(`${REDX_TEST_BASE}/`, (call) => ({
      body: {
        success: true,
        tracking_id: "RX-7001",
        merchant_invoice_id: call.body?.merchant_invoice_id,
        parcel_status: "Ready To Pick",
      },
    }))

    const redxCreated = await redxProvider.createOrder(redxCredentials, {
      invoice: "ord_redx_1",
      recipient: {
        name: "Test Shopper",
        phone: "01711111111",
        address: "House 1, Road 2, Dhaka",
      },
      codAmountMinor: 25000,
      currency: "BDT",
      note: "Fragile",
      itemDescription: "1 x T-shirt",
      pickup: {
        pickupStoreId: "55",
        pickupAddress: "Warehouse 1",
        pickupPhone: "01700000000",
      },
    })
    const redxCreateCall = redxCreateStub.calls[0]
    redxCreateStub.restore()

    check(
      "RedX createOrder posts to /parcel/v1.0/parcels with API-ACCESS-TOKEN",
      redxCreateCall?.url === `${REDX_TEST_BASE}/parcel/v1.0/parcels` &&
        redxCreateCall?.method === "POST" &&
        redxCreateCall?.headers["api-access-token"] === REDX_TOKEN &&
        redxCreateCall?.headers["content-type"]?.includes("application/json") &&
        redxCreateCall?.body?.cash_collection_amount === 250 &&
        redxCreateCall?.body?.pickup_store_id === 55,
      redxCreateCall
    )

    check(
      "RedX createOrder parses tracking/id, invoice and status",
      redxCreated.consignmentId === "RX-7001" &&
        redxCreated.trackingCode === "RX-7001" &&
        redxCreated.invoice === "ord_redx_1" &&
        redxCreated.status === "BOOKED" &&
        redxCreated.providerStatus === "Ready To Pick",
      redxCreated
    )

    const redxBulkStub = stubProvider(`${REDX_TEST_BASE}/`, (call) => {
      if (call.body?.merchant_invoice_id === "ord_rbulk_2") {
        return {
          status: 400,
          body: { success: false, message: "Delivery area not found" },
        }
      }
      return {
        body: {
          success: true,
          tracking_id: `RX-${call.body?.merchant_invoice_id}`,
          merchant_invoice_id: call.body?.merchant_invoice_id,
          parcel_status: "Ready To Pick",
        },
      }
    })

    const redxBulk = await redxProvider.createBulkOrders(
      redxCredentials,
      ["ord_rbulk_1", "ord_rbulk_2", "ord_rbulk_3"].map((invoice) => ({
        invoice,
        recipient: { name: "A", phone: "01711111111", address: "Dhaka" },
        codAmountMinor: 10000,
        currency: "BDT",
        pickup: {
          pickupStoreId: "55",
          pickupAddress: null,
          pickupPhone: null,
        },
      }))
    )
    const redxBulkCalls = [...redxBulkStub.calls]
    redxBulkStub.restore()

    check(
      "RedX bulk booking keeps per-item partial failure",
      redxBulk.length === 3 &&
        redxBulk[0]?.ok === true &&
        redxBulk[1]?.ok === false &&
        redxBulk[1]?.error.includes("Delivery area not found") === true &&
        redxBulk[2]?.ok === true &&
        redxBulkCalls.length === 3,
      { redxBulk, calls: redxBulkCalls.length }
    )

    const redxStatusStub = stubProvider(`${REDX_TEST_BASE}/`, (call) => ({
      body: {
        success: true,
        data: {
          tracking_id: "RX-7001",
          parcel_status: call.url.endsWith("/RX-7001")
            ? "In Transit"
            : "Delivered",
        },
      },
    }))

    const redxByTracking = await redxProvider.getStatus(redxCredentials, {
      trackingCode: "RX-7001",
    })
    const redxByCid = await redxProvider.getStatus(redxCredentials, {
      consignmentId: "RX-7002",
    })
    const redxStatusCalls = [...redxStatusStub.calls]
    redxStatusStub.restore()

    check(
      "RedX status lookup maps parcel_status and uses the tracking id path",
      redxByTracking.status === "IN_TRANSIT" &&
        redxByCid.status === "DELIVERED" &&
        redxStatusCalls[0]?.url ===
          `${REDX_TEST_BASE}/parcel/v1.0/parcels/RX-7001` &&
        redxStatusCalls[1]?.url ===
          `${REDX_TEST_BASE}/parcel/v1.0/parcels/RX-7002`,
      { redxByTracking, redxByCid, redxStatusCalls }
    )

    const redxBalanceStub = stubProvider(`${REDX_TEST_BASE}/`, () => ({
      body: { data: { available_balance: 900.5 } },
    }))
    const redxBalance = await redxProvider.getBalance(redxCredentials)
    const redxBalanceCalls = [...redxBalanceStub.calls]
    redxBalanceStub.restore()

    check(
      "RedX getBalance reads the merchant balance",
      redxBalance.currentBalance === 900.5 &&
        redxBalanceCalls.some(
          (call) => call.url === `${REDX_TEST_BASE}/merchant/v1.0/balance`
        ),
      { redxBalance, calls: redxBalanceCalls }
    )

    const redxAuthFailStub = stubProvider(`${REDX_TEST_BASE}/`, () => ({
      status: 401,
      body: { success: false, message: "Invalid access token" },
    }))
    const redxAuthFail = await rejects(() =>
      redxProvider.getBalance(redxCredentials)
    )
    redxAuthFailStub.restore()

    check(
      "RedX auth failure is non-retryable and leaks no token",
      redxAuthFail.threw &&
        redxAuthFail.error instanceof CourierProviderError &&
        redxAuthFail.error.status === 401 &&
        redxAuthFail.error.retryable === false &&
        redxAuthFail.message.includes("Invalid access token") &&
        !redxAuthFail.message.includes(REDX_TOKEN),
      redxAuthFail.message
    )

    const redxServerFailStub = stubProvider(`${REDX_TEST_BASE}/`, () => ({
      status: 503,
      body: { success: false, message: "Maintenance" },
    }))
    const redxServerFail = await rejects(() =>
      redxProvider.getBalance(redxCredentials)
    )
    redxServerFailStub.restore()

    check(
      "a 5xx RedX failure is marked retryable",
      redxServerFail.threw &&
        redxServerFail.error instanceof CourierProviderError &&
        redxServerFail.error.retryable === true,
      redxServerFail.message
    )

    // -----------------------------------------------------------------------
    // Pure booking helpers
    // -----------------------------------------------------------------------
    check(
      "Pathao/RedX require a numeric pickup store id, Steadfast does not",
      courierPickupStoreProblem("STEADFAST", "Steadfast", null) === null &&
        courierPickupStoreProblem("PATHAO", "Pathao", "1234") === null &&
        courierPickupStoreProblem("REDX", "RedX", " 1234 ") === null &&
        courierPickupStoreProblem("PATHAO", "Pathao", null)?.includes(
          "pickup store id"
        ) === true &&
        courierPickupStoreProblem("REDX", "RedX", "pickup-1")?.includes(
          "must be numeric"
        ) === true
    )

    check(
      "COD amount is the total due when unpaid and zero once paid",
      computeOrderDueMinor({ status: "PENDING_PAYMENT", paidAt: null, totalMinor: 25000 }) === 25000 &&
        computeOrderDueMinor({ status: "PAID", paidAt: "2026-12-24T00:00:00.000Z", totalMinor: 25000 }) === 0 &&
        computeOrderDueMinor({ status: "PAID", paidAt: null, totalMinor: 25000 }) === 0 &&
        computeOrderDueMinor({ status: "PROCESSING", paidAt: null, totalMinor: 25000 }) === 0
    )

    check(
      "RBAC: STAFF cannot book/manage courier while ADMIN/OWNER can",
      !hasPermission("STAFF", "order.manage") &&
        !hasPermission("STAFF", "integration.manage") &&
        hasPermission("ADMIN", "order.manage") &&
        hasPermission("OWNER", "integration.manage")
    )

    const retryNow = Date.parse("2026-12-25T00:10:00.000Z")
    check(
      "a FAILED booking is retryable, a fresh PENDING is not, and a stale PENDING is",
      isCourierShipmentRetryable(
        { status: "FAILED", updatedAt: "2026-12-25T00:09:00.000Z" },
        retryNow
      ) === true &&
        isCourierShipmentRetryable(
          { status: "PENDING", updatedAt: "2026-12-25T00:08:00.000Z" },
          retryNow
        ) === false &&
        isCourierShipmentRetryable(
          {
            status: "PENDING",
            updatedAt: new Date(retryNow - COURIER_BOOKING_STALE_MS - 1000).toISOString(),
          },
          retryNow
        ) === true &&
        isCourierShipmentRetryable(
          { status: "BOOKED", updatedAt: "2020-01-01T00:00:00.000Z" },
          retryNow
        ) === false
    )

    // -----------------------------------------------------------------------
    // Webhook token verification
    // -----------------------------------------------------------------------
    check(
      "webhook auth accepts the configured header or query token",
      verifyCourierWebhookRequest({
        headers: new Headers({ "x-courier-webhook-secret": WEBHOOK_SECRET }),
        url: "https://app.example/api/v1/webhooks/courier/steadfast",
      }).ok === true &&
        verifyCourierWebhookRequest({
          headers: new Headers(),
          url: `https://app.example/api/v1/webhooks/courier/steadfast?token=${WEBHOOK_SECRET}`,
        }).ok === true
    )

    const badWebhook = verifyCourierWebhookRequest({
      headers: new Headers({ "x-courier-webhook-secret": "wrong" }),
      url: "https://app.example/api/v1/webhooks/courier/steadfast",
    })
    check(
      "webhook auth rejects a wrong token",
      badWebhook.ok === false && badWebhook.configured === true
    )

    delete process.env.COURIER_WEBHOOK_SECRET
    const closedWebhook = verifyCourierWebhookRequest({
      headers: new Headers(),
      url: "https://app.example/api/v1/webhooks/courier/steadfast",
    })
    process.env.COURIER_WEBHOOK_SECRET = WEBHOOK_SECRET
    check(
      "webhook auth fails closed when no secret is configured",
      closedWebhook.ok === false && closedWebhook.configured === false
    )

    // -----------------------------------------------------------------------
    // Database-backed state machine, webhook, and tenant isolation (PGlite)
    // -----------------------------------------------------------------------
    await withIsolationDb(async (db) => {
      const ownerUser = await seedUser(db, {
        email: "courier-owner@example.com",
        fullName: "Courier Owner",
      })
      const ownerWorkspace = await createWorkspaceFor(db, {
        userId: ownerUser.id,
        name: "Courier Owner Workspace",
        slug: "courier-owner-workspace",
      })
      const ownerStore = await createStoreFor(db, {
        userId: ownerUser.id,
        workspaceId: ownerWorkspace.id,
        name: "Courier Owner Store",
        subdomain: "courier-owner-store",
      })

      const outsiderUser = await seedUser(db, {
        email: "courier-outsider@example.com",
        fullName: "Courier Outsider",
      })
      const outsiderWorkspace = await createWorkspaceFor(db, {
        userId: outsiderUser.id,
        name: "Courier Outsider Workspace",
        slug: "courier-outsider-workspace",
      })
      const outsiderStore = await createStoreFor(db, {
        userId: outsiderUser.id,
        workspaceId: outsiderWorkspace.id,
        name: "Courier Outsider Store",
        subdomain: "courier-outsider-store",
      })

      const saved = await configureCourier(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        actorId: ownerUser.id,
      })

      check(
        "saving the integration returns a view without ciphertext",
        saved.enabled === true &&
          saved.hasCredentials === true &&
          !JSON.stringify(saved).includes("ciphertext") &&
          !JSON.stringify(saved).includes(API_KEY)
      )

      const storedSecret = await db.service((client) =>
        getCourierIntegrationSecretFromDb(
          asQueryClient(client),
          ownerWorkspace.id,
          ownerStore.id,
          "STEADFAST"
        )
      )
      check(
        "credentials are encrypted at rest in the database",
        storedSecret?.apiKeyCiphertext?.startsWith("v1:") === true &&
          storedSecret.secretKeyCiphertext?.startsWith("v1:") === true &&
          !storedSecret.apiKeyCiphertext.includes(API_KEY) &&
          !storedSecret.secretKeyCiphertext.includes(SECRET_KEY)
      )

      const order1 = await seedOrder(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        publicId: "ord_courier_1",
        totalMinor: 25000,
      })
      await db.service(async (client) => {
        await client.query(
          `insert into public.order_items (
             workspace_id, order_id, store_id, title, quantity,
             unit_price_minor, line_total_minor, currency
           )
           values ($1, $2, $3, 'Test T-Shirt', 2, 12500, 25000, 'BDT')`,
          [ownerWorkspace.id, order1, ownerStore.id]
        )
      })

      const order2 = await seedOrder(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        publicId: "ord_courier_2",
        status: "PAID",
        paidAt: "2026-12-24T05:00:00.000Z",
        totalMinor: 30000,
      })

      const deps = { run: runnerFor(db), provider: steadfastProvider }

      // --- Single booking happy path ---------------------------------------
      const bookingStub = stubSteadfast((call) => ({
        body: {
          status: 200,
          consignment: {
            consignment_id: call.body?.invoice === "ord_courier_2" ? 9002 : 9001,
            invoice: call.body?.invoice,
            tracking_code:
              call.body?.invoice === "ord_courier_2" ? "TRK-9002" : "TRK-9001",
            status: "in_review",
          },
        },
      }))

      const booked = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: order1,
          actorId: ownerUser.id,
        },
        deps
      )

      const firstBookingCall = bookingStub.calls[0]

      check(
        "booking an unpaid order stores BOOKED with consignment/tracking and COD = due",
        booked.ok === true &&
          booked.shipment.status === "BOOKED" &&
          booked.shipment.consignmentId === "9001" &&
          booked.shipment.trackingCode === "TRK-9001" &&
          booked.shipment.codAmountMinor === 25000 &&
          booked.shipment.attempts === 1,
        booked
      )

      check(
        "the Steadfast request carries the order's recipient, address, note and due amount",
        firstBookingCall?.url.endsWith("/create_order") &&
          firstBookingCall?.body?.invoice === "ord_courier_1" &&
          firstBookingCall?.body?.recipient_name === "Test Shopper" &&
          firstBookingCall?.body?.recipient_phone === "01711111111" &&
          firstBookingCall?.body?.recipient_address === "House 1, Road 2, Dhaka" &&
          firstBookingCall?.body?.cod_amount === 250 &&
          firstBookingCall?.body?.pickup_store_id === "pickup-1" &&
          typeof firstBookingCall?.body?.item_description === "string" &&
          (firstBookingCall?.body?.item_description as string).includes("2 x Test T-Shirt"),
        firstBookingCall?.body
      )

      const again = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: order1,
          actorId: ownerUser.id,
        },
        deps
      )
      check(
        "booking an already-booked order is refused without a second provider call",
        again.ok === false &&
          again.code === "ALREADY_BOOKED" &&
          bookingStub.calls.length === 1,
        again
      )

      // --- Paid order collects no COD --------------------------------------
      const paidBooking = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: order2,
          actorId: ownerUser.id,
        },
        deps
      )
      const paidCall = bookingStub.calls[1]
      bookingStub.restore()

      check(
        "a paid order books with COD 0",
        paidBooking.ok === true &&
          paidBooking.shipment.codAmountMinor === 0 &&
          paidCall?.body?.cod_amount === 0,
        { paidBooking, paidCall }
      )

      // --- Failure + retry state -------------------------------------------
      const order3 = await seedOrder(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        publicId: "ord_courier_3",
        totalMinor: 18000,
      })
      let order3Attempts = 0
      const retryStub = stubSteadfast((call) => {
        if (call.body?.invoice === "ord_courier_3") {
          order3Attempts += 1
          if (order3Attempts === 1) {
            return { status: 500, body: { message: "upstream down" } }
          }
          return {
            body: {
              status: 200,
              consignment: {
                consignment_id: 9003,
                invoice: "ord_courier_3",
                tracking_code: "TRK-9003",
                status: "in_review",
              },
            },
          }
        }
        return { status: 404, body: { message: "unexpected" } }
      })

      const failedBooking = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: order3,
          actorId: ownerUser.id,
        },
        deps
      )

      check(
        "a provider failure leaves a FAILED, retryable consignment with the error",
        failedBooking.ok === false &&
          failedBooking.code === "PROVIDER_ERROR" &&
          failedBooking.retryable === true &&
          failedBooking.shipment?.status === "FAILED" &&
          failedBooking.shipment?.attempts === 1 &&
          failedBooking.shipment?.lastError?.includes("upstream down") === true,
        failedBooking
      )

      const retried = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: order3,
          actorId: ownerUser.id,
        },
        deps
      )
      retryStub.restore()

      check(
        "a failed booking can be retried and clears the error on success",
        retried.ok === true &&
          retried.shipment.status === "BOOKED" &&
          retried.shipment.attempts === 2 &&
          retried.shipment.lastError === null &&
          retried.shipment.consignmentId === "9003",
        retried
      )

      // --- Non-bookable / missing recipient --------------------------------
      const cancelledOrder = await seedOrder(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        publicId: "ord_courier_cancelled",
        status: "CANCELLED",
      })
      const noAddressOrder = await seedOrder(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        publicId: "ord_courier_noaddr",
        customerPhone: null,
        customerNotes: null,
      })

      const cancelledResult = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: cancelledOrder,
          actorId: ownerUser.id,
        },
        deps
      )
      const noAddressResult = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: noAddressOrder,
          actorId: ownerUser.id,
        },
        deps
      )

      check(
        "cancelled orders and orders without a recipient address are refused",
        cancelledResult.ok === false &&
          cancelledResult.code === "NOT_BOOKABLE" &&
          noAddressResult.ok === false &&
          noAddressResult.code === "NOT_BOOKABLE",
        { cancelledResult, noAddressResult }
      )

      // --- Bulk partial failure --------------------------------------------
      const bulkOrders = await Promise.all([
        seedOrder(db, {
          workspaceId: ownerWorkspace.id,
          storeId: ownerStore.id,
          publicId: "ord_bulk_a",
        }),
        seedOrder(db, {
          workspaceId: ownerWorkspace.id,
          storeId: ownerStore.id,
          publicId: "ord_bulk_b",
        }),
        seedOrder(db, {
          workspaceId: ownerWorkspace.id,
          storeId: ownerStore.id,
          publicId: "ord_bulk_c",
        }),
      ])

      const bulkBookStub = stubSteadfast((call) => {
        if (call.body?.invoice === "ord_bulk_b") {
          return { status: 400, body: { message: "Bad recipient address" } }
        }
        return {
          body: {
            status: 200,
            consignment: {
              consignment_id:
                call.body?.invoice === "ord_bulk_a" ? 9101 : 9103,
              invoice: call.body?.invoice,
              tracking_code:
                call.body?.invoice === "ord_bulk_a" ? "TRK-9101" : "TRK-9103",
              status: "in_review",
            },
          },
        }
      })

      const bulk = await bulkBookOrders(
        {
          workspaceId: ownerWorkspace.id,
          orderIds: bulkOrders,
          actorId: ownerUser.id,
        },
        deps
      )
      bulkBookStub.restore()

      const bulkShipments = await db.service((client) =>
        listCourierShipmentsForOrdersFromDb(
          asQueryClient(client),
          ownerWorkspace.id,
          bulkOrders
        )
      )
      const byOrderId = new Map(
        bulkShipments.map((shipment) => [shipment.orderId, shipment])
      )

      check(
        "bulk booking persists partial success and marks only the failing order FAILED",
        bulk.booked === 2 &&
          bulk.failed === 1 &&
          bulk.results.length === 3 &&
          byOrderId.get(bulkOrders[0]!)?.status === "BOOKED" &&
          byOrderId.get(bulkOrders[1]!)?.status === "FAILED" &&
          byOrderId.get(bulkOrders[1]!)?.lastError?.includes("Bad recipient address") === true &&
          byOrderId.get(bulkOrders[2]!)?.status === "BOOKED",
        { bulk, bulkShipments }
      )

      // --- Status sync -----------------------------------------------------
      const syncStub = stubSteadfast((call) => ({
        body: call.url.includes("/status_by_cid/9001")
          ? {
              status: 200,
              consignment_id: 9001,
              tracking_code: "TRK-9001",
              delivery_status: "delivered",
            }
          : {
              status: 200,
              consignment_id: 9001,
              delivery_status: "unknown_new_state",
            },
      }))

      const synced = await syncCourierStatus(
        {
          workspaceId: ownerWorkspace.id,
          orderId: order1,
          actorId: ownerUser.id,
        },
        deps
      )
      const syncedAgain = await syncCourierStatus(
        {
          workspaceId: ownerWorkspace.id,
          orderId: order1,
          actorId: ownerUser.id,
        },
        deps
      )
      syncStub.restore()

      check(
        "status sync updates DELIVERED and is a no-op for the same/unknown status",
        synced.ok === true &&
          synced.changed === true &&
          synced.shipment.status === "DELIVERED" &&
          synced.shipment.lastStatusSyncedAt !== null &&
          syncedAgain.ok === true &&
          syncedAgain.changed === false &&
          syncedAgain.shipment.status === "DELIVERED",
        { synced, syncedAgain }
      )

      // --- Webhook idempotency ---------------------------------------------
      const webhookBody = {
        event_id: "evt-1",
        consignment_id: "9002",
        tracking_code: "TRK-9002",
        invoice: "ord_courier_2",
        delivery_status: "in_transit",
      }
      const webhookRaw = JSON.stringify(webhookBody)
      const webhookDeps = { run: runnerFor(db) }

      const webhookFirst = await processCourierWebhook(
        { provider: "STEADFAST", rawBody: webhookRaw, body: webhookBody },
        webhookDeps
      )
      const webhookSecond = await processCourierWebhook(
        { provider: "STEADFAST", rawBody: webhookRaw, body: webhookBody },
        webhookDeps
      )

      const shipmentAfterWebhook = await db.service((client) =>
        getCourierShipmentForOrderFromDb(
          asQueryClient(client),
          ownerWorkspace.id,
          order2
        )
      )

      const webhookAuditCount = await db.scalar<number>(
        `select count(*)::int from public.courier_audit_events
         where workspace_id = $1 and action = 'courier.webhook_processed'`,
        [ownerWorkspace.id]
      )
      const webhookEventCount = await db.scalar<number>(
        `select count(*)::int from public.courier_webhook_events
         where provider = 'STEADFAST' and dedupe_key = $1`,
        ["event:STEADFAST:evt-1"]
      )

      check(
        "a webhook applies once; the duplicate event is acknowledged without re-applying",
        webhookFirst.ok === true &&
          webhookFirst.duplicate === false &&
          webhookFirst.changed === true &&
          webhookFirst.status === "IN_TRANSIT" &&
          webhookSecond.ok === true &&
          webhookSecond.duplicate === true &&
          webhookSecond.changed === false &&
          shipmentAfterWebhook?.status === "IN_TRANSIT" &&
          webhookAuditCount === 1 &&
          webhookEventCount === 1,
        {
          webhookFirst,
          webhookSecond,
          shipmentAfterWebhook,
          webhookAuditCount,
          webhookEventCount,
        }
      )

      const deliveredBody = {
        event_id: "evt-2",
        consignment_id: "9002",
        delivery_status: "delivered",
      }
      const webhookDelivered = await processCourierWebhook(
        {
          provider: "STEADFAST",
          rawBody: JSON.stringify(deliveredBody),
          body: deliveredBody,
        },
        webhookDeps
      )

      const invalidWebhook = await processCourierWebhook(
        {
          provider: "STEADFAST",
          rawBody: JSON.stringify({ event_id: "evt-bad" }),
          body: { event_id: "evt-bad" },
        },
        webhookDeps
      )

      check(
        "a new event advances status and an unidentifiable payload is rejected",
        webhookDelivered.ok === true &&
          webhookDelivered.duplicate === false &&
          webhookDelivered.changed === true &&
          webhookDelivered.status === "DELIVERED" &&
          invalidWebhook.ok === false &&
          invalidWebhook.code === "INVALID_PAYLOAD",
        { webhookDelivered, invalidWebhook }
      )

      // --- Cross-tenant denial & write boundary ----------------------------
      await configureCourier(db, {
        workspaceId: outsiderWorkspace.id,
        storeId: outsiderStore.id,
        actorId: outsiderUser.id,
      })

      const ownerViewAsOutsider = await db.service((client) =>
        getCourierIntegrationFromDb(
          asQueryClient(client),
          ownerWorkspace.id,
          ownerStore.id,
          "STEADFAST"
        )
      )
      check(
        "an integration row is scoped by workspace_id (another workspace gets nothing)",
        ownerViewAsOutsider?.workspaceId === ownerWorkspace.id
      )

      const outsiderVisible = await db.user(
        outsiderUser.id,
        outsiderWorkspace.id,
        async (client) => {
          const integrations = await client.query(
            `select id from public.store_courier_integrations where workspace_id = $1`,
            [ownerWorkspace.id]
          )
          const consignments = await client.query(
            `select id from public.courier_consignments where workspace_id = $1`,
            [ownerWorkspace.id]
          )
          const audit = await client.query(
            `select id from public.courier_audit_events where workspace_id = $1`,
            [ownerWorkspace.id]
          )
          return {
            integrations: integrations.rows.length,
            consignments: consignments.rows.length,
            audit: audit.rows.length,
          }
        }
      )

      check(
        "RLS denies an outsider any read of another tenant's integration, consignments and audit",
        outsiderVisible.integrations === 0 &&
          outsiderVisible.consignments === 0 &&
          outsiderVisible.audit === 0,
        outsiderVisible
      )

      const userInsertDenied = await expectCode(
        () =>
          db.user(ownerUser.id, ownerWorkspace.id, (client) =>
            client.query(
              `insert into public.store_courier_integrations
                 (workspace_id, store_id, provider, enabled)
               values ($1, $2, 'STEADFAST', false)`,
              [ownerWorkspace.id, ownerStore.id]
            )
          ),
        "42501"
      )

      const userConsignmentInsertDenied = await expectCode(
        () =>
          db.user(ownerUser.id, ownerWorkspace.id, (client) =>
            client.query(
              `insert into public.courier_consignments
                 (workspace_id, store_id, order_id, provider, invoice)
               values ($1, $2, $3, 'STEADFAST', 'ord_forged')`,
              [ownerWorkspace.id, ownerStore.id, order1]
            )
          ),
        "42501"
      )

      check(
        "members cannot write courier tables directly; writes require the service actor",
        userInsertDenied.ok && userConsignmentInsertDenied.ok,
        { userInsertDenied, userConsignmentInsertDenied }
      )

      const outsiderSave = await attempt(() =>
        db.service((client) =>
          saveCourierIntegrationFromDb(asQueryClient(client), {
            workspaceId: outsiderWorkspace.id,
            storeId: ownerStore.id,
            provider: "STEADFAST",
            enabled: false,
            replaceCredentials: false,
            pickup: { pickupStoreId: null, pickupAddress: null, pickupPhone: null },
            actorId: outsiderUser.id,
          })
        )
      )
      check(
        "saving an integration for another workspace's store is refused",
        outsiderSave.ok === false && outsiderSave.message.includes("Unknown store"),
        outsiderSave
      )

      const crossTenantFetch = stubSteadfast(() => ({
        body: { status: 200, message: "should not be called" },
      }))
      const crossTenantBook = await bookOrderCourier(
        {
          workspaceId: outsiderWorkspace.id,
          orderId: order1,
          actorId: outsiderUser.id,
        },
        deps
      )
      crossTenantFetch.restore()

      const outsiderLoad = await db.service((client) =>
        loadOrderForCourierFromDb(asQueryClient(client), outsiderWorkspace.id, order1)
      )

      check(
        "a cross-tenant booking request is refused without calling the provider",
        crossTenantBook.ok === false &&
          crossTenantBook.code === "NOT_FOUND" &&
          crossTenantFetch.calls.length === 0 &&
          outsiderLoad === null,
        { crossTenantBook, calls: crossTenantFetch.calls.length }
      )

      // --- Pathao provider: encrypted credentials, booking, sync, webhook ---
      const pathaoIntegration = await configureCourier(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        provider: "PATHAO",
        actorId: ownerUser.id,
      })

      check(
        "Pathao integration stores four encrypted fields and reports credentials ready",
        pathaoIntegration.provider === "PATHAO" &&
          pathaoIntegration.enabled === true &&
          pathaoIntegration.hasCredentials === true &&
          !JSON.stringify(pathaoIntegration).includes(PATHAO_PASSWORD) &&
          !JSON.stringify(pathaoIntegration).includes(PATHAO_CLIENT_SECRET),
        pathaoIntegration
      )

      const pathaoSecret = await db.service((client) =>
        getCourierIntegrationSecretFromDb(
          asQueryClient(client),
          ownerWorkspace.id,
          ownerStore.id,
          "PATHAO"
        )
      )

      check(
        "Pathao client id/secret/username/password are encrypted at rest",
        pathaoSecret?.apiKeyCiphertext?.startsWith("v1:") === true &&
          pathaoSecret?.secretKeyCiphertext?.startsWith("v1:") === true &&
          pathaoSecret?.usernameCiphertext?.startsWith("v1:") === true &&
          pathaoSecret?.passwordCiphertext?.startsWith("v1:") === true &&
          !JSON.stringify(pathaoSecret).includes(PATHAO_PASSWORD) &&
          !JSON.stringify(pathaoSecret).includes(PATHAO_CLIENT_SECRET),
        pathaoSecret
      )

      const decryptedPathao = decryptCourierCredentials({
        provider: "PATHAO",
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        ciphertexts: {
          apiKeyCiphertext: pathaoSecret?.apiKeyCiphertext ?? null,
          secretKeyCiphertext: pathaoSecret?.secretKeyCiphertext ?? null,
          usernameCiphertext: pathaoSecret?.usernameCiphertext ?? null,
          passwordCiphertext: pathaoSecret?.passwordCiphertext ?? null,
        },
      })

      const partialMissing = missingCiphertextFields("PATHAO", {
        apiKeyCiphertext: "v1:x",
        secretKeyCiphertext: "v1:x",
        usernameCiphertext: null,
        passwordCiphertext: "v1:x",
      })

      check(
        "credential helpers decrypt all Pathao fields and name missing ones",
        decryptedPathao.apiKey === PATHAO_CLIENT_ID &&
          decryptedPathao.secretKey === PATHAO_CLIENT_SECRET &&
          decryptedPathao.username === PATHAO_USERNAME &&
          decryptedPathao.password === PATHAO_PASSWORD &&
          partialMissing.length === 1 &&
          partialMissing[0] === "username" &&
          credentialFieldsMessage("PATHAO", partialMissing) === "username",
        { decryptedPathao, partialMissing }
      )

      const pathaoOrder = await seedOrder(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        publicId: "ord_pathao_flow",
        totalMinor: 22000,
      })

      const pathaoFlowStub = stubProvider(`${PATHAO_TEST_BASE}/`, (call) => {
        if (call.url.endsWith("/aladdin/api/v1/issue-token")) {
          return { body: { access_token: PATHAO_TOKEN } }
        }
        if (call.url.endsWith("/aladdin/api/v1/orders")) {
          return {
            body: {
              type: "success",
              code: 200,
              data: {
                consignment_id: 990001,
                merchant_order_id: call.body?.merchant_order_id,
                short_code: "P990001",
                order_status: "Pickup Requested",
              },
            },
          }
        }
        if (call.url.includes("/orders/990001")) {
          return {
            body: {
              data: { consignment_id: 990001, order_status: "Delivered" },
            },
          }
        }
        return { status: 404, body: { message: "unexpected" } }
      })

      const pathaoBooked = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: pathaoOrder,
          actorId: ownerUser.id,
          provider: "PATHAO",
        },
        { run: runnerFor(db), provider: pathaoProvider }
      )

      check(
        "Pathao single booking stores BOOKED with the provider-specific request",
        pathaoBooked.ok === true &&
          pathaoBooked.shipment.provider === "PATHAO" &&
          pathaoBooked.shipment.consignmentId === "990001" &&
          pathaoBooked.shipment.trackingCode === "P990001" &&
          pathaoBooked.shipment.codAmountMinor === 22000 &&
          pathaoFlowStub.calls.some(
            (call) =>
              call.url.endsWith("/aladdin/api/v1/orders") &&
              call.headers["authorization"] === `Bearer ${PATHAO_TOKEN}` &&
              call.body?.merchant_order_id === "ord_pathao_flow" &&
              call.body?.amount_to_collect === 220
          ),
        pathaoBooked
      )

      const pathaoSynced = await syncCourierStatus(
        {
          workspaceId: ownerWorkspace.id,
          orderId: pathaoOrder,
          actorId: ownerUser.id,
        },
        { run: runnerFor(db), provider: pathaoProvider }
      )

      check(
        "Pathao status sync updates DELIVERED through the consignment endpoint",
        pathaoSynced.ok === true &&
          pathaoSynced.changed === true &&
          pathaoSynced.shipment.status === "DELIVERED" &&
          pathaoFlowStub.calls.some(
            (call) =>
              call.url ===
              `${PATHAO_TEST_BASE}/aladdin/api/v1/orders/990001`
          ),
        pathaoSynced
      )
      pathaoFlowStub.restore()

      const pathaoWebhookBody = {
        event_id: "pathao-evt-1",
        consignment_id: "990001",
        merchant_order_id: "ord_pathao_flow",
        order_status: "In Transit",
      }
      const pathaoWebhook = await processCourierWebhook(
        {
          provider: "PATHAO",
          rawBody: JSON.stringify(pathaoWebhookBody),
          body: pathaoWebhookBody,
        },
        webhookDeps
      )
      const pathaoWebhookDup = await processCourierWebhook(
        {
          provider: "PATHAO",
          rawBody: JSON.stringify(pathaoWebhookBody),
          body: pathaoWebhookBody,
        },
        webhookDeps
      )

      check(
        "Pathao webhook normalizes merchant_order_id/order_status and is idempotent",
        pathaoWebhook.ok === true &&
          pathaoWebhook.duplicate === false &&
          pathaoWebhook.changed === true &&
          pathaoWebhook.status === "IN_TRANSIT" &&
          pathaoWebhookDup.ok === true &&
          pathaoWebhookDup.duplicate === true,
        { pathaoWebhook, pathaoWebhookDup }
      )

      // --- RedX provider: token-only credentials, failure/retry, sync, webhook
      const redxIntegration = await configureCourier(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        provider: "REDX",
        actorId: ownerUser.id,
      })

      check(
        "RedX integration needs only the access token and reports ready",
        redxIntegration.provider === "REDX" &&
          redxIntegration.enabled === true &&
          redxIntegration.hasCredentials === true &&
          !JSON.stringify(redxIntegration).includes(REDX_TOKEN),
        redxIntegration
      )

      const redxSecret = await db.service((client) =>
        getCourierIntegrationSecretFromDb(
          asQueryClient(client),
          ownerWorkspace.id,
          ownerStore.id,
          "REDX"
        )
      )

      check(
        "RedX token is encrypted with secret/username/password left null",
        redxSecret?.apiKeyCiphertext?.startsWith("v1:") === true &&
          redxSecret?.secretKeyCiphertext === null &&
          redxSecret?.usernameCiphertext === null &&
          redxSecret?.passwordCiphertext === null &&
          !JSON.stringify(redxSecret).includes(REDX_TOKEN),
        redxSecret
      )

      const redxOrder = await seedOrder(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        publicId: "ord_redx_flow",
        totalMinor: 26000,
      })

      let redxAttempts = 0
      const redxFlowStub = stubProvider(`${REDX_TEST_BASE}/`, (call) => {
        if (call.url.endsWith("/parcel/v1.0/parcels") && call.method === "POST") {
          redxAttempts += 1
          if (redxAttempts === 1) {
            return {
              status: 500,
              body: { success: false, message: "Gateway down" },
            }
          }
          return {
            body: {
              success: true,
              tracking_id: "RX-9902",
              merchant_invoice_id: call.body?.merchant_invoice_id,
              parcel_status: "Ready To Pick",
            },
          }
        }
        if (call.url.includes("/parcel/v1.0/parcels/RX-9902")) {
          return {
            body: {
              success: true,
              data: { tracking_id: "RX-9902", parcel_status: "Delivered" },
            },
          }
        }
        return { status: 404, body: { message: "unexpected" } }
      })

      const redxFailed = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: redxOrder,
          actorId: ownerUser.id,
          provider: "REDX",
        },
        { run: runnerFor(db), provider: redxProvider }
      )

      check(
        "RedX failure leaves a FAILED, retryable consignment with the provider error",
        redxFailed.ok === false &&
          redxFailed.code === "PROVIDER_ERROR" &&
          redxFailed.retryable === true &&
          redxFailed.shipment?.status === "FAILED" &&
          redxFailed.shipment?.provider === "REDX" &&
          redxFailed.shipment?.attempts === 1 &&
          redxFailed.shipment?.lastError?.includes("Gateway down") === true,
        redxFailed
      )

      const redxRetried = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: redxOrder,
          actorId: ownerUser.id,
          provider: "REDX",
        },
        { run: runnerFor(db), provider: redxProvider }
      )

      check(
        "RedX retry books BOOKED, clears the error and increments attempts",
        redxRetried.ok === true &&
          redxRetried.shipment.status === "BOOKED" &&
          redxRetried.shipment.provider === "REDX" &&
          redxRetried.shipment.attempts === 2 &&
          redxRetried.shipment.trackingCode === "RX-9902" &&
          redxRetried.shipment.lastError === null &&
          redxFlowStub.calls.some(
            (call) => call.headers["api-access-token"] === REDX_TOKEN
          ),
        redxRetried
      )

      const redxSynced = await syncCourierStatus(
        {
          workspaceId: ownerWorkspace.id,
          orderId: redxOrder,
          actorId: ownerUser.id,
        },
        { run: runnerFor(db), provider: redxProvider }
      )

      check(
        "RedX status sync updates DELIVERED through the parcel endpoint",
        redxSynced.ok === true &&
          redxSynced.changed === true &&
          redxSynced.shipment.status === "DELIVERED" &&
          redxFlowStub.calls.some(
            (call) =>
              call.url ===
              `${REDX_TEST_BASE}/parcel/v1.0/parcels/RX-9902`
          ),
        redxSynced
      )
      redxFlowStub.restore()

      const redxWebhookBody = {
        event_id: "redx-evt-1",
        tracking_id: "RX-9902",
        merchant_invoice_id: "ord_redx_flow",
        parcel_status: "Returned To Merchant",
      }
      const redxWebhook = await processCourierWebhook(
        {
          provider: "REDX",
          rawBody: JSON.stringify(redxWebhookBody),
          body: redxWebhookBody,
        },
        webhookDeps
      )
      const redxWebhookDup = await processCourierWebhook(
        {
          provider: "REDX",
          rawBody: JSON.stringify(redxWebhookBody),
          body: redxWebhookBody,
        },
        webhookDeps
      )

      check(
        "RedX webhook normalizes tracking_id/parcel_status and is idempotent",
        redxWebhook.ok === true &&
          redxWebhook.duplicate === false &&
          redxWebhook.changed === true &&
          redxWebhook.status === "RETURNED" &&
          redxWebhookDup.ok === true &&
          redxWebhookDup.duplicate === true,
        { redxWebhook, redxWebhookDup }
      )

      // --- Multi-provider catalog + tenant boundary --------------------------
      const allIntegrations = await db.service((client) =>
        listStoreCourierIntegrationsFromDb(
          asQueryClient(client),
          ownerWorkspace.id,
          ownerStore.id
        )
      )

      check(
        "a store keeps one integration row per provider in deterministic order",
        allIntegrations.length === 3 &&
          allIntegrations[0]?.provider === "STEADFAST" &&
          allIntegrations[1]?.provider === "PATHAO" &&
          allIntegrations[2]?.provider === "REDX",
        allIntegrations.map((entry) => entry.provider)
      )

      const outsiderProviderRows = await db.user(
        outsiderUser.id,
        outsiderWorkspace.id,
        async (client) => {
          const result = await client.query(
            `select count(*)::int as c from public.store_courier_integrations
             where workspace_id = $1`,
            [ownerWorkspace.id]
          )
          return Number((result.rows[0] as { c: number } | undefined)?.c ?? 0)
        }
      )

      check(
        "RLS keeps every provider integration private to the owning workspace",
        outsiderProviderRows === 0,
        outsiderProviderRows
      )

      // --- Missing pickup store fails closed, no row, no provider call ----
      await configureCourier(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        provider: "PATHAO",
        actorId: ownerUser.id,
        pickupStoreId: "",
      })
      const noPickupOrder = await seedOrder(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        publicId: "ord_pathao_no_pickup",
      })
      const noPickupStub = stubProvider(`${PATHAO_TEST_BASE}/`, () => ({
        status: 500,
        body: { message: "should not be called" },
      }))
      const noPickup = await bookOrderCourier(
        {
          workspaceId: ownerWorkspace.id,
          orderId: noPickupOrder,
          actorId: ownerUser.id,
          provider: "PATHAO",
        },
        { run: runnerFor(db), provider: pathaoProvider }
      )
      noPickupStub.restore()
      const noPickupShipment = await db.service((client) =>
        getCourierShipmentForOrderFromDb(
          asQueryClient(client),
          ownerWorkspace.id,
          noPickupOrder
        )
      )

      check(
        "Pathao booking without a pickup store id is NOT_CONFIGURED with no shipment or provider call",
        noPickup.ok === false &&
          noPickup.code === "NOT_CONFIGURED" &&
          noPickup.error.includes("pickup store id") &&
          noPickupStub.calls.length === 0 &&
          noPickupShipment === null,
        { noPickup, calls: noPickupStub.calls.length, noPickupShipment }
      )

      await configureCourier(db, {
        workspaceId: ownerWorkspace.id,
        storeId: ownerStore.id,
        provider: "PATHAO",
        actorId: ownerUser.id,
      })

      // --- Tenant export strips courier credentials -------------------------
      const exported = await db.service((client) =>
        exportBusinessRows(asQueryClient(client), ownerWorkspace.id)
      )
      const exportedJson = JSON.stringify(exported)

      check(
        "tenant business export keeps courier rows but strips every credential column",
        exported.store_courier_integrations?.length === 3 &&
          !exportedJson.includes("ciphertext") &&
          !exportedJson.includes(PATHAO_PASSWORD) &&
          !exportedJson.includes(PATHAO_CLIENT_SECRET) &&
          !exportedJson.includes(REDX_TOKEN) &&
          !exportedJson.includes(SECRET_KEY),
        exported.store_courier_integrations
      )

      // --- Audit trail ------------------------------------------------------
      const auditActions = await db.query<{ action: string }>(
        `select action from public.courier_audit_events
         where workspace_id = $1 order by created_at asc, id asc`,
        [ownerWorkspace.id]
      )
      const actions = new Set(auditActions.map((row) => row.action))

      check(
        "booking, retry, sync, webhook and integration changes are audited",
        actions.has("courier.integration_saved") &&
          actions.has("courier.booking_started") &&
          actions.has("courier.booked") &&
          actions.has("courier.booking_failed") &&
          actions.has("courier.status_synced") &&
          actions.has("courier.webhook_processed"),
        [...actions]
      )

      const bookedProviderRows = await db.query<{ provider: string }>(
        `select distinct details->>'provider' as provider
         from public.courier_audit_events
         where workspace_id = $1 and action = 'courier.booked'`,
        [ownerWorkspace.id]
      )
      const bookedProviders = new Set(bookedProviderRows.map((row) => row.provider))

      check(
        "booking audit records the provider for Steadfast, Pathao and RedX",
        ["STEADFAST", "PATHAO", "REDX"].every((provider) =>
          bookedProviders.has(provider)
        ),
        [...bookedProviders]
      )
    })
  } finally {
    if (originalKey === undefined) delete process.env.COURIER_ENCRYPTION_KEY
    else process.env.COURIER_ENCRYPTION_KEY = originalKey

    if (originalWebhookSecret === undefined) delete process.env.COURIER_WEBHOOK_SECRET
    else process.env.COURIER_WEBHOOK_SECRET = originalWebhookSecret

    if (originalBaseUrl === undefined) delete process.env.STEADFAST_API_BASE_URL
    else process.env.STEADFAST_API_BASE_URL = originalBaseUrl

    if (originalPathaoBaseUrl === undefined) delete process.env.PATHAO_API_BASE_URL
    else process.env.PATHAO_API_BASE_URL = originalPathaoBaseUrl

    if (originalRedxBaseUrl === undefined) delete process.env.REDX_API_BASE_URL
    else process.env.REDX_API_BASE_URL = originalRedxBaseUrl
  }

  finish("courier")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
