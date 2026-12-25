/**
 * The UddoktaPay payment adapter.
 *
 * MOCKED, NOT LIVE: `fetch` is stubbed for every case below. No request leaves
 * this process and no real credentials are used. What matters here is the
 * translation and the trust boundary: the checkout request the provider
 * expects, the fact that only the server-side verify-payment response can
 * produce SUCCEEDED, and the rejection of anything that is not a final result.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import type { PaymentIntent } from "../../lib/payments/types.ts"

const { check, finish } = createChecker()

const BASE_URL = "https://pay.example.com/"
const API_KEY = "uddoktapay-test-key-do-not-log"
const WEBHOOK_PATH = "/api/v1/webhooks/payments/uddoktapay"

type Call = {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

function stubFetch(response: {
  status?: number
  body?: unknown
}): { calls: Call[]; restore: () => void } {
  const calls: Call[] = []
  const originalFetch = globalThis.fetch

  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}

    for (const [key, value] of new Headers(init?.headers).entries()) {
      headers[key.toLowerCase()] = value
    }

    calls.push({
      url: String(url),
      method: init?.method ?? "GET",
      headers,
      body: String(init?.body ?? ""),
    })

    return new Response(JSON.stringify(response.body ?? {}), {
      status: response.status ?? 200,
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

async function rejects(
  run: () => Promise<unknown>
): Promise<{ threw: boolean; message: string }> {
  try {
    await run()
    return { threw: false, message: "" }
  } catch (error) {
    return {
      threw: true,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

function intent(overrides: Partial<PaymentIntent> = {}): PaymentIntent {
  return {
    attemptId: "attempt-1",
    amountMinor: 1250,
    currency: "BDT",
    description: "Test order",
    returnUrl: "https://shop.example.com/order/abc",
    idempotencyKey: "idem-1",
    ...overrides,
  }
}

function jsonRequest(
  body: unknown,
  headers: Record<string, string> = {}
): { rawBody: string; headers: Headers } {
  return {
    rawBody: JSON.stringify(body),
    headers: new Headers(headers),
  }
}

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

async function main() {
  const originalBaseUrl = process.env.UDDOKTAPAY_BASE_URL
  const originalApiKey = process.env.UDDOKTAPAY_API_KEY
  const originalStoreId = process.env.SSLCOMMERZ_STORE_ID
  const originalStorePassword = process.env.SSLCOMMERZ_STORE_PASSWORD
  const originalSandbox = process.env.SSLCOMMERZ_SANDBOX
  const originalNodeEnv = process.env.NODE_ENV

  // Set before the dynamic import, as a deployment would.
  process.env.UDDOKTAPAY_BASE_URL = BASE_URL
  process.env.UDDOKTAPAY_API_KEY = API_KEY

  const { uddoktapay, uddoktapayConfigured, UDDOKTAPAY_KEY } = await import(
    "../../lib/payments/uddoktapay.ts"
  )
  const { sslcommerz, sslcommerzConfigured, SSLCOMMERZ_KEY } = await import(
    "../../lib/payments/sslcommerz.ts"
  )

  // --- Configured / unconfigured -------------------------------------------

  check("both base URL and API key mean configured", uddoktapayConfigured())

  delete process.env.UDDOKTAPAY_API_KEY
  check("a missing API key means not configured", !uddoktapayConfigured())

  process.env.UDDOKTAPAY_API_KEY = API_KEY
  delete process.env.UDDOKTAPAY_BASE_URL
  check("a missing base URL means not configured", !uddoktapayConfigured())

  process.env.UDDOKTAPAY_BASE_URL = "   "
  process.env.UDDOKTAPAY_API_KEY = "   "
  check("whitespace-only values are not configured", !uddoktapayConfigured())

  process.env.UDDOKTAPAY_BASE_URL = BASE_URL
  process.env.UDDOKTAPAY_API_KEY = API_KEY

  const unconfiguredSession = await rejects(() => {
    delete process.env.UDDOKTAPAY_BASE_URL
    return uddoktapay.createSession(intent())
  })

  process.env.UDDOKTAPAY_BASE_URL = BASE_URL

  check(
    "an unconfigured adapter refuses to open a session",
    unconfiguredSession.threw &&
      unconfiguredSession.message.includes("not configured"),
    unconfiguredSession
  )

  // --- Creating a session --------------------------------------------------

  const created = stubFetch({
    body: {
      status: true,
      payment_url: "https://pay.example.com/checkout/inv_1",
    },
  })

  const session = await uddoktapay.createSession(intent())
  const createCall = created.calls[0]
  const createBody = JSON.parse(createCall?.body ?? "{}")
  created.restore()

  check(
    "the checkout request goes to checkout-v2 on the configured base URL",
    createCall?.url === "https://pay.example.com/api/checkout-v2" &&
      createCall?.method === "POST",
    createCall
  )

  check(
    "the API key is sent in the provider's header",
    createCall?.headers["rt-uddoktapay-api-key"] === API_KEY &&
      createCall?.headers["content-type"] === "application/json",
    createCall?.headers
  )

  check(
    "the amount is a decimal string built from minor units",
    createBody.amount === "12.50",
    createBody.amount
  )

  check(
    "the reference is ours, prefixed BK and within 30 characters",
    session.providerReference.startsWith("BK") &&
      session.providerReference.length <= 30,
    session.providerReference
  )

  check(
    "metadata carries the reference and the attempt id",
    createBody.metadata?.provider_reference === session.providerReference &&
      createBody.metadata?.attempt_id === "attempt-1",
    createBody.metadata
  )

  check(
    "the redirect URL carries the return marker and the webhook URL does not",
    createBody.redirect_url ===
      `https://shop.example.com${WEBHOOK_PATH}?gateway=return` &&
      createBody.webhook_url === `https://shop.example.com${WEBHOOK_PATH}` &&
      createBody.return_type === "POST",
    {
      redirect_url: createBody.redirect_url,
      webhook_url: createBody.webhook_url,
      return_type: createBody.return_type,
    }
  )

  check(
    "the shopper is sent to the provider's payment URL",
    session.redirectUrl === "https://pay.example.com/checkout/inv_1",
    session.redirectUrl
  )

  check(
    "neutral placeholders stand in for customer identity",
    createBody.full_name === "Online shopper" &&
      createBody.email === "shopper@example.com",
    { full_name: createBody.full_name, email: createBody.email }
  )

  check(
    "cancel_url defaults to the return URL",
    createBody.cancel_url === "https://shop.example.com/order/abc",
    createBody.cancel_url
  )

  // --- Platform billing callback path --------------------------------------

  const platform = stubFetch({
    body: { status: true, payment_url: "https://pay.example.com/checkout/inv_2" },
  })

  await uddoktapay.createSession(
    intent({
      callbackPath: "/api/v1/webhooks/platform-payments/uddoktapay",
      cancelUrl: "https://shop.example.com/billing?payment=cancelled",
    })
  )

  const platformBody = JSON.parse(platform.calls[0]?.body ?? "{}")
  platform.restore()

  check(
    "a callback path is honoured for both redirect and webhook URLs",
    platformBody.redirect_url ===
      "https://shop.example.com/api/v1/webhooks/platform-payments/uddoktapay?gateway=return" &&
      platformBody.webhook_url ===
        "https://shop.example.com/api/v1/webhooks/platform-payments/uddoktapay",
    {
      redirect_url: platformBody.redirect_url,
      webhook_url: platformBody.webhook_url,
    }
  )

  check(
    "an explicit cancel URL is passed through",
    platformBody.cancel_url ===
      "https://shop.example.com/billing?payment=cancelled",
    platformBody.cancel_url
  )

  // --- Refusals ------------------------------------------------------------

  const nonBdt = await rejects(() =>
    uddoktapay.createSession(intent({ currency: "USD" }))
  )

  check(
    "a non-BDT currency is refused before reaching the provider",
    nonBdt.threw && nonBdt.message.includes("BDT"),
    nonBdt
  )

  const zeroAmount = await rejects(() =>
    uddoktapay.createSession(intent({ amountMinor: 0 }))
  )

  check(
    "a zero amount is refused",
    zeroAmount.threw && zeroAmount.message.includes("nothing"),
    zeroAmount
  )

  const refused = stubFetch({
    body: { status: false, message: "Invalid amount" },
  })

  const refusal = await rejects(() => uddoktapay.createSession(intent()))
  refused.restore()

  check(
    "a provider refusal throws with the provider's message",
    refusal.threw && refusal.message.includes("Invalid amount"),
    refusal
  )

  const failedStatus = stubFetch({
    status: 502,
    body: { message: "Upstream unavailable" },
  })

  const badStatus = await rejects(() => uddoktapay.createSession(intent()))
  failedStatus.restore()

  check(
    "a non-2xx checkout response throws with the status and message",
    badStatus.threw &&
      badStatus.message.includes("502") &&
      badStatus.message.includes("Upstream unavailable"),
    badStatus
  )

  // --- Verifying a webhook -------------------------------------------------

  const verifiedResponse = {
    status: "COMPLETED",
    invoice_id: "inv_123",
    amount: "12.50",
    metadata: {
      provider_reference: "BKREF123",
      attempt_id: "attempt-1",
    },
    payment_method: "bKash",
  }

  const verified = stubFetch({ body: verifiedResponse })

  const result = await uddoktapay.verifyWebhook(
    jsonRequest(
      {
        invoice_id: "inv_123",
        status: "COMPLETED",
        metadata: { provider_reference: "BKREF123" },
      },
      { "RT-UDDOKTAPAY-API-KEY": API_KEY }
    )
  )

  const verifyCall = verified.calls[0]
  verified.restore()

  check(
    "verify-payment is called server-side with the invoice id and our key",
    verifyCall?.url === "https://pay.example.com/api/verify-payment" &&
      verifyCall?.method === "POST" &&
      verifyCall?.headers["rt-uddoktapay-api-key"] === API_KEY &&
      JSON.parse(verifyCall?.body ?? "{}").invoice_id === "inv_123",
    verifyCall
  )

  check(
    "the verified result is mapped from the verification response",
    result.outcome === "SUCCEEDED" &&
      result.providerReference === "BKREF123" &&
      result.amountMinor === 1250 &&
      result.currency === "BDT" &&
      result.providerEventId === "inv_123" &&
      result.providerTransactionId === "inv_123" &&
      result.eventType === "COMPLETED",
    result
  )

  check(
    "the verified response is kept as the audit payload",
    JSON.stringify(result.payload) === JSON.stringify(verifiedResponse),
    result.payload
  )

  // The browser redirect posts a form and carries no API-key header. The
  // verification call is what makes it trustworthy.
  const formVerified = stubFetch({ body: verifiedResponse })

  const formResult = await uddoktapay.verifyWebhook({
    rawBody: "invoice_id=inv_123&status=COMPLETED",
    headers: new Headers(),
  })

  formVerified.restore()

  check(
    "a form-urlencoded redirect without the key header is verified server-side",
    formResult.outcome === "SUCCEEDED" &&
      formResult.providerEventId === "inv_123" &&
      formVerified.calls.length === 1,
    formResult
  )

  // --- Rejections ----------------------------------------------------------

  const wrongKey = stubFetch({ body: verifiedResponse })

  const wrongKeyResult = await rejects(() =>
    uddoktapay.verifyWebhook(
      jsonRequest(
        { invoice_id: "inv_123" },
        { "RT-UDDOKTAPAY-API-KEY": "not-our-key" }
      )
    )
  )
  wrongKey.restore()

  check(
    "a notification carrying a different API key is rejected before verification",
    wrongKeyResult.threw &&
      wrongKeyResult.message.includes("API key") &&
      wrongKey.calls.length === 0,
    { result: wrongKeyResult, calls: wrongKey.calls.length }
  )

  const missingInvoice = stubFetch({ body: verifiedResponse })

  const missingInvoiceResult = await rejects(() =>
    uddoktapay.verifyWebhook(jsonRequest({ status: "COMPLETED" }))
  )
  missingInvoice.restore()

  check(
    "a notification without an invoice id is rejected",
    missingInvoiceResult.threw &&
      missingInvoiceResult.message.includes("invoice id") &&
      missingInvoice.calls.length === 0,
    missingInvoiceResult
  )

  const pending = stubFetch({
    body: {
      ...verifiedResponse,
      status: "PENDING",
    },
  })

  const pendingResult = await rejects(() =>
    uddoktapay.verifyWebhook(jsonRequest({ invoice_id: "inv_123" }))
  )
  pending.restore()

  check(
    "a PENDING verification is rejected rather than mapped to a final outcome",
    pendingResult.threw && pendingResult.message.includes("PENDING"),
    pendingResult
  )

  // The body claims success; the provider's own answer says otherwise. Only
  // the verification response may decide.
  const claimed = stubFetch({
    body: {
      ...verifiedResponse,
      status: "PENDING",
    },
  })

  const claimedResult = await rejects(() =>
    uddoktapay.verifyWebhook(
      jsonRequest({
        invoice_id: "inv_123",
        status: "COMPLETED",
        amount: "12.50",
        metadata: { provider_reference: "BKREF123" },
      })
    )
  )
  claimed.restore()

  check(
    "an unverified body claiming COMPLETED cannot override verify-payment",
    claimedResult.threw && claimedResult.message.includes("PENDING"),
    claimedResult
  )

  const missingMetadata = stubFetch({
    body: {
      status: "COMPLETED",
      invoice_id: "inv_123",
      amount: "12.50",
    },
  })

  const missingMetadataResult = await rejects(() =>
    uddoktapay.verifyWebhook(jsonRequest({ invoice_id: "inv_123" }))
  )
  missingMetadata.restore()

  check(
    "a verification without metadata is rejected",
    missingMetadataResult.threw &&
      missingMetadataResult.message.includes("metadata"),
    missingMetadataResult
  )

  const verifyFailed = stubFetch({
    status: 500,
    body: { message: "Verification unavailable" },
  })

  const verifyFailedResult = await rejects(() =>
    uddoktapay.verifyWebhook(jsonRequest({ invoice_id: "inv_123" }))
  )
  verifyFailed.restore()

  check(
    "a non-2xx verification response is rejected",
    verifyFailedResult.threw &&
      verifyFailedResult.message.includes("500") &&
      verifyFailedResult.message.includes("Verification unavailable"),
    verifyFailedResult
  )

  // --- Amount parsing ------------------------------------------------------

  const onePaisa = stubFetch({
    body: {
      ...verifiedResponse,
      amount: "0.01",
    },
  })

  const onePaisaResult = await uddoktapay.verifyWebhook(
    jsonRequest({ invoice_id: "inv_123" })
  )
  onePaisa.restore()

  check(
    "a decimal string of 0.01 parses to one minor unit",
    onePaisaResult.amountMinor === 1,
    onePaisaResult.amountMinor
  )

  const numericAmount = stubFetch({
    body: {
      ...verifiedResponse,
      amount: 12.5,
    },
  })

  const numericAmountResult = await uddoktapay.verifyWebhook(
    jsonRequest({ invoice_id: "inv_123" })
  )
  numericAmount.restore()

  check(
    "a numeric amount is parsed to minor units",
    numericAmountResult.amountMinor === 1250,
    numericAmountResult.amountMinor
  )

  // --- Registry ------------------------------------------------------------

  process.env.UDDOKTAPAY_BASE_URL = BASE_URL
  process.env.UDDOKTAPAY_API_KEY = API_KEY
  process.env.SSLCOMMERZ_STORE_ID = "test-store"
  process.env.SSLCOMMERZ_STORE_PASSWORD = "test-password"

  type RegistryModule = typeof import("../../lib/payments/registry.ts")

  const configuredRegistry = (await import(
    new URL("../../lib/payments/registry.ts?configured", import.meta.url).href
  )) as RegistryModule

  const configuredKeys = configuredRegistry
    .publicProviders()
    .map((provider) => provider.key)

  check(
    "UddoktaPay is first and the default when configured",
    configuredRegistry.defaultPaymentProvider()?.key === UDDOKTAPAY_KEY &&
      configuredKeys[0] === UDDOKTAPAY_KEY &&
      configuredKeys.indexOf(UDDOKTAPAY_KEY) <
        configuredKeys.indexOf("sslcommerz"),
    configuredKeys
  )

  check(
    "the registry exports the UddoktaPay key",
    configuredRegistry.UDDOKTAPAY_KEY === "uddoktapay"
  )

  delete process.env.UDDOKTAPAY_BASE_URL
  delete process.env.UDDOKTAPAY_API_KEY

  const unconfiguredRegistry = (await import(
    new URL("../../lib/payments/registry.ts?unconfigured", import.meta.url).href
  )) as RegistryModule

  check(
    "an unconfigured UddoktaPay is absent from the registry",
    unconfiguredRegistry.getPaymentProvider(UDDOKTAPAY_KEY) === null &&
      unconfiguredRegistry.defaultPaymentProvider()?.key !== UDDOKTAPAY_KEY,
    unconfiguredRegistry.publicProviders()
  )

  // --- SSLCommerz: documented sandbox credentials in production ------------

  // MOCKED, NOT LIVE: fetch is stubbed where a call is expected. These walk the
  // environment matrix, then confirm the adapter itself refuses the documented
  // sandbox account in production.

  const sslcommerzEnv = (overrides: {
    nodeEnv?: string | undefined
    sandbox?: string | undefined
    storeId?: string | undefined
    storePassword?: string | undefined
  }): void => {
    setEnv("NODE_ENV", overrides.nodeEnv)
    setEnv("SSLCOMMERZ_SANDBOX", overrides.sandbox)
    setEnv("SSLCOMMERZ_STORE_ID", overrides.storeId)
    setEnv("SSLCOMMERZ_STORE_PASSWORD", overrides.storePassword)
  }

  sslcommerzEnv({ nodeEnv: "production" })
  check(
    "production without SSLCommerz credentials is not configured",
    !sslcommerzConfigured()
  )

  sslcommerzEnv({
    nodeEnv: "production",
    storeId: "prod-store",
    storePassword: "prod-password",
  })
  check(
    "production with both SSLCommerz credentials is configured",
    sslcommerzConfigured()
  )

  sslcommerzEnv({
    nodeEnv: "production",
    sandbox: "false",
    storeId: "prod-store",
    storePassword: "prod-password",
  })
  check(
    "production with live credentials is configured",
    sslcommerzConfigured()
  )

  sslcommerzEnv({ nodeEnv: "production", storeId: "prod-store" })
  check(
    "production with only one SSLCommerz credential is not configured",
    !sslcommerzConfigured()
  )

  sslcommerzEnv({ nodeEnv: "development" })
  check(
    "development without SSLCommerz credentials uses the documented sandbox",
    sslcommerzConfigured()
  )

  sslcommerzEnv({ nodeEnv: "development", sandbox: "false" })
  check(
    "live mode without SSLCommerz credentials is not configured",
    !sslcommerzConfigured()
  )

  sslcommerzEnv({
    nodeEnv: "development",
    sandbox: "false",
    storeId: "live-store",
    storePassword: "live-password",
  })
  check(
    "live mode with both SSLCommerz credentials is configured",
    sslcommerzConfigured()
  )

  // Defence in depth: even a direct call must not use the shared sandbox
  // account in production.
  sslcommerzEnv({ nodeEnv: "production" })

  const blockedSessionFetch = stubFetch({ body: {} })
  const blockedSession = await rejects(() =>
    sslcommerz.createSession(intent())
  )
  blockedSessionFetch.restore()

  const blockedWebhookFetch = stubFetch({ body: {} })
  const blockedWebhook = await rejects(() =>
    sslcommerz.verifyWebhook({
      rawBody: "status=VALID&tran_id=tran-1&val_id=val-1",
      headers: new Headers(),
    })
  )
  blockedWebhookFetch.restore()

  check(
    "production refuses a direct createSession with the documented sandbox",
    blockedSession.threw &&
      blockedSession.message.includes("not configured") &&
      blockedSessionFetch.calls.length === 0,
    blockedSession
  )

  check(
    "production refuses a direct verifyWebhook with the documented sandbox",
    blockedWebhook.threw &&
      blockedWebhook.message.includes("not configured") &&
      blockedWebhookFetch.calls.length === 0,
    blockedWebhook
  )

  // Development still uses the documented sandbox account for a smoke test.
  sslcommerzEnv({ nodeEnv: "development" })

  const devSession = stubFetch({
    body: {
      status: "SUCCESS",
      GatewayPageURL: "https://sandbox.sslcommerz.com/gwprocess/v4/api.php",
    },
  })
  await sslcommerz.createSession(intent())
  const devCall = devSession.calls[0]
  devSession.restore()
  const devBody = new URLSearchParams(devCall?.body ?? "")

  check(
    "development without credentials sends the documented sandbox account",
    devCall?.url.startsWith("https://sandbox.sslcommerz.com/") &&
      devBody.get("store_id") === "testbox" &&
      devBody.get("store_passwd") === "qwerty",
    devCall
  )

  // --- Registry: production without SSLCommerz credentials -----------------

  sslcommerzEnv({ nodeEnv: "production" })
  setEnv("UDDOKTAPAY_BASE_URL", undefined)
  setEnv("UDDOKTAPAY_API_KEY", undefined)

  const prodEmptyRegistry = (await import(
    new URL("../../lib/payments/registry.ts?production-empty", import.meta.url)
      .href
  )) as RegistryModule

  const prodEmptyKeys = prodEmptyRegistry
    .publicProviders()
    .map((provider) => provider.key)

  check(
    "SSLCommerz is absent from the production registry without credentials",
    prodEmptyRegistry.getPaymentProvider(SSLCOMMERZ_KEY) === null &&
      prodEmptyRegistry.getPaymentProvider(UDDOKTAPAY_KEY) === null &&
      prodEmptyKeys.length === 0,
    prodEmptyKeys
  )

  sslcommerzEnv({
    nodeEnv: "production",
    storeId: "prod-store",
    storePassword: "prod-password",
  })

  const prodConfiguredRegistry = (await import(
    new URL(
      "../../lib/payments/registry.ts?production-configured",
      import.meta.url
    ).href
  )) as RegistryModule

  const prodConfiguredKeys = prodConfiguredRegistry
    .publicProviders()
    .map((provider) => provider.key)

  check(
    "SSLCommerz is present in the production registry with credentials",
    prodConfiguredRegistry.getPaymentProvider(SSLCOMMERZ_KEY)?.key ===
      SSLCOMMERZ_KEY &&
      prodConfiguredKeys.length === 1 &&
      prodConfiguredKeys[0] === SSLCOMMERZ_KEY,
    prodConfiguredKeys
  )

  // --- Restore -------------------------------------------------------------

  if (originalBaseUrl === undefined) {
    delete process.env.UDDOKTAPAY_BASE_URL
  } else {
    process.env.UDDOKTAPAY_BASE_URL = originalBaseUrl
  }

  if (originalApiKey === undefined) {
    delete process.env.UDDOKTAPAY_API_KEY
  } else {
    process.env.UDDOKTAPAY_API_KEY = originalApiKey
  }

  if (originalStoreId === undefined) {
    delete process.env.SSLCOMMERZ_STORE_ID
  } else {
    process.env.SSLCOMMERZ_STORE_ID = originalStoreId
  }

  if (originalStorePassword === undefined) {
    delete process.env.SSLCOMMERZ_STORE_PASSWORD
  } else {
    process.env.SSLCOMMERZ_STORE_PASSWORD = originalStorePassword
  }

  setEnv("SSLCOMMERZ_SANDBOX", originalSandbox)
  setEnv("NODE_ENV", originalNodeEnv)

  finish("payments")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
