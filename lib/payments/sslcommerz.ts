import { isBdtCurrency } from "../locale/bd"
import type {
  PaymentIntent,
  PaymentProvider,
  PaymentResult,
  PaymentSession,
  RefundRequest,
  RefundResult,
  WebhookRequest,
} from "./types"

/**
 * SSLCommerz, hosted checkout (API v4).
 *
 * https://developer.sslcommerz.com/doc/v4/
 *
 * The shape of the integration, and the two things that are easy to get wrong:
 *
 * 1. **The notification is not proof.** SSLCommerz does not sign its IPN. Anyone
 *    who learns a tran_id can POST a `status=VALID` to the success URL. The only
 *    evidence that money moved is the Order Validation API, called server-side
 *    with the store credentials against the `val_id` from the notification. That
 *    call is the whole reason `verifyWebhook` is asynchronous, and it happens
 *    before any outcome is returned. A failure to validate is a failure to
 *    verify, not a payment.
 *
 * 2. **Amounts arrive in two currencies.** We are charged in the store's
 *    currency, but a non-BDT transaction is settled in BDT at the provider's
 *    rate. `amount` is the settled figure and `currency_amount` is what we sent,
 *    so the comparison uses `currency_amount` whenever the provider reports the
 *    currency we asked for. Comparing the settled figure against a USD order
 *    would reject every real payment.
 *
 * Only the hosted flow is implemented. Easy Checkout (their embedded widget)
 * needs a script on the storefront and buys nothing the redirect does not.
 */

const SANDBOX_BASE = "https://sandbox.sslcommerz.com"
const LIVE_BASE = "https://securepay.sslcommerz.com"

/**
 * The sandbox account from SSLCommerz's own documentation.
 *
 * Published, shared by everyone reading the docs, and useless for taking money -
 * which makes it the right default for a first smoke test before the merchant
 * has registered their own sandbox store. Configure real credentials and this is
 * never used.
 */
const DOCUMENTED_SANDBOX_STORE_ID = "testbox"
const DOCUMENTED_SANDBOX_STORE_PASSWORD = "qwerty"

export const SSLCOMMERZ_KEY = "sslcommerz"

/** How long to wait on the provider before giving up. */
const REQUEST_TIMEOUT_MS = 20_000

type Credentials = {
  storeId: string
  storePassword: string
  baseUrl: string
  isSandbox: boolean
  /** True when either credential falls back to the documented sandbox account. */
  usingDocumentedSandbox: boolean
}

function credentials(): Credentials {
  // Sandbox unless production is stated outright. A misconfigured environment
  // that silently took real cards would be a far worse failure than one that
  // quietly tested.
  const isSandbox = process.env.SSLCOMMERZ_SANDBOX !== "false"
  const envStoreId = process.env.SSLCOMMERZ_STORE_ID?.trim() ?? ""
  const envStorePassword = process.env.SSLCOMMERZ_STORE_PASSWORD?.trim() ?? ""

  return {
    storeId: envStoreId || (isSandbox ? DOCUMENTED_SANDBOX_STORE_ID : ""),
    storePassword:
      envStorePassword || (isSandbox ? DOCUMENTED_SANDBOX_STORE_PASSWORD : ""),
    baseUrl: isSandbox ? SANDBOX_BASE : LIVE_BASE,
    isSandbox,
    // A partial pair still fills the missing half from the documented account,
    // so the defaults are in play unless both came from the environment.
    usingDocumentedSandbox:
      isSandbox && (envStoreId === "" || envStorePassword === ""),
  }
}

/** True when this deployment can take money through SSLCommerz. */
export function sslcommerzConfigured(): boolean {
  const { storeId, storePassword, isSandbox, usingDocumentedSandbox } =
    credentials()

  if (!usingDocumentedSandbox && storeId && storePassword) {
    return true
  }

  // The documented sandbox account covers local development, but it is not a
  // reason to offer the gateway in production.
  return isSandbox && process.env.NODE_ENV !== "production"
}

/**
 * Refuses credentials that are not safe to use in this environment.
 *
 * The registry already keeps the documented sandbox account out of production,
 * but a direct call must not be able to fall back to it either.
 */
function assertConfigured(config: Credentials): void {
  if (config.usingDocumentedSandbox && process.env.NODE_ENV === "production") {
    throw new Error(
      "SSLCommerz is not configured: the documented sandbox account cannot be used in production"
    )
  }

  if (!config.storeId || !config.storePassword) {
    throw new Error("SSLCommerz is not configured")
  }
}

/**
 * Minor units to the decimal string the provider expects.
 *
 * Integer arithmetic rather than `amount / 100`, which turns 1990 into
 * 19.899999999999999 for some values.
 */
function toDecimalString(amountMinor: number): string {
  const sign = amountMinor < 0 ? "-" : ""
  const absolute = Math.abs(amountMinor)

  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`
}

/** The provider's decimal string back to minor units. */
function toMinorUnits(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.round(value * 100)
  }

  if (typeof value !== "string" || value.trim() === "") {
    return null
  }

  const parsed = Number.parseFloat(value)

  return Number.isFinite(parsed) ? Math.round(parsed * 100) : null
}

/**
 * A transaction id that fits the provider's 30-character limit.
 *
 * Ours, not theirs, which is what makes the notification traceable: the value
 * comes back on every IPN and is how the attempt is found. A uuid would be 36
 * characters and rejected.
 */
function newTransactionId(): string {
  const random = crypto.randomUUID().replace(/-/g, "")

  return `LL${Date.now().toString(36).toUpperCase()}${random.slice(0, 16).toUpperCase()}`
}

type Notification = Record<string, string>

/** The provider posts `application/x-www-form-urlencoded`. */
function parseNotification(rawBody: string): Notification {
  const params = new URLSearchParams(rawBody)
  const result: Notification = {}

  for (const [key, value] of params.entries()) {
    result[key] = value
  }

  return result
}

const OUTCOMES: Record<string, PaymentResult["outcome"]> = {
  VALID: "SUCCEEDED",
  VALIDATED: "SUCCEEDED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED",
  EXPIRED: "EXPIRED",
  // The shopper reached the gateway and picked nothing. The order will never be
  // paid, so it is closed rather than left holding a slot.
  UNATTEMPTED: "CANCELLED",
}

export const sslcommerz: PaymentProvider = {
  key: SSLCOMMERZ_KEY,
  label: "Card, bank or mobile banking",
  isTest: false,

  async createSession(intent: PaymentIntent): Promise<PaymentSession> {
    const config = credentials()
    assertConfigured(config)
    const { storeId, storePassword, baseUrl } = config

    if (intent.amountMinor <= 0) {
      throw new Error("SSLCommerz was asked to collect nothing")
    }

    // Launch is BDT-only. Refusing here matches UddoktaPay and stops a non-BDT
    // order from being silently converted to taka at the provider's rate.
    if (!isBdtCurrency(intent.currency)) {
      throw new Error(`SSLCommerz only collects BDT, not ${intent.currency}`)
    }

    const transactionId = newTransactionId()

    // Where the provider sends the shopper, and where it sends its own
    // notification, are both the webhook route - not the order page.
    //
    // SSLCommerz posts the outcome *to* the success, failure and cancellation
    // URLs, so pointing them at the order page meant the shopper was returned
    // there with the payment never verified by anyone: the page rendered, said
    // "waiting for payment", and the money was invisible to us. The webhook
    // verifies, records, and then redirects on to the order page itself.
    //
    // The marker is what tells the route a browser is following it (redirect to
    // the order) rather than a server-to-server IPN (just acknowledge it).
    const notificationUrl = webhookUrl(intent.returnUrl, intent.callbackPath)

    const body = new URLSearchParams({
      store_id: storeId,
      store_passwd: storePassword,
      total_amount: toDecimalString(intent.amountMinor),
      currency: intent.currency,
      tran_id: transactionId,
      product_category: "general",
      product_name: intent.description.slice(0, 255),
      product_profile: "general",
      product_amount: toDecimalString(intent.amountMinor),
      // Mandatory fields that exist for their logistics product. "NO" keeps the
      // shipping and pickup fields out of scope, which is what a single-product
      // storefront selling one thing needs.
      shipping_method: "NO",
      num_of_item: "1",
      success_url: withReturnMarker(notificationUrl),
      fail_url: withReturnMarker(notificationUrl),
      cancel_url: withReturnMarker(notificationUrl),
      // Server-to-server, so a shopper who closes the tab still settles the
      // order. Not reachable on a local machine; the browser redirect above
      // covers development.
      ipn_url: notificationUrl,
      cus_name: "Online shopper",
      cus_email: "shopper@example.com",
      cus_phone: "00000000000",
      cus_add1: "N/A",
      cus_city: "N/A",
      cus_country: "Bangladesh",
      cus_postcode: "0000",
      // Their panel, not ours: this is how an operator matches a transaction in
      // the SSLCommerz dashboard to the attempt in our database.
      value_a: intent.attemptId,
      value_b: intent.idempotencyKey.slice(0, 255),
    })

    const response = await fetch(`${baseUrl}/gwprocess/v4/api.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!response.ok) {
      throw new Error(`SSLCommerz session request failed (${response.status})`)
    }

    const payload = (await response.json()) as {
      status?: string
      failedreason?: string
      GatewayPageURL?: string
    }

    if (payload.status !== "SUCCESS" || !payload.GatewayPageURL) {
      throw new Error(
        payload.failedreason || "SSLCommerz refused to open a session"
      )
    }

    return {
      providerReference: transactionId,
      redirectUrl: payload.GatewayPageURL,
    }
  },

  async verifyWebhook(request: WebhookRequest): Promise<PaymentResult> {
    const config = credentials()
    assertConfigured(config)
    const { storeId, storePassword, baseUrl } = config

    const body = parseNotification(request.rawBody)
    const status = (body.status ?? "").toUpperCase()
    const outcome = OUTCOMES[status]

    if (!outcome) {
      throw new Error(`SSLCommerz sent an unknown status: ${status || "none"}`)
    }

    const transactionId = body.tran_id ?? ""

    if (!transactionId) {
      throw new Error("SSLCommerz notification is missing its transaction id")
    }

    // The store id in the body is theirs to send, but a notification for another
    // merchant's store is not ours to act on.
    if (body.store_id && body.store_id !== storeId) {
      throw new Error("SSLCommerz notification is for a different store")
    }

    if (outcome !== "SUCCEEDED") {
      // Nothing to validate: a declined or abandoned payment has no val_id, and
      // there is no outcome better than the one the provider just reported. The
      // amount is passed through so apply_payment_result records what was
      // attempted; it is only ever compared for a success.
      return {
        providerEventId: `${transactionId}:${status}`,
        providerReference: transactionId,
        outcome,
        providerTransactionId:
          typeof body.bank_tran_id === "string" && body.bank_tran_id !== ""
            ? body.bank_tran_id
            : null,
        amountMinor: toMinorUnits(body.currency_amount ?? body.amount),
        currency: (body.currency_type || body.currency || "").toUpperCase() || null,
        eventType: `sslcommerz.${status.toLowerCase()}`,
        payload: body,
      }
    }

    const validationId = body.val_id ?? ""

    if (!validationId) {
      throw new Error("SSLCommerz reported a successful payment with no val_id")
    }

    // The step that makes this trustworthy. Everything above is a claim made by
    // whoever sent the request; this is the provider answering for itself.
    const query = new URLSearchParams({
      val_id: validationId,
      store_id: storeId,
      store_passwd: storePassword,
      format: "json",
    })

    const response = await fetch(
      `${baseUrl}/validator/api/validationserverAPI.php?${query}`,
      {
        method: "GET",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }
    )

    if (!response.ok) {
      throw new Error(`SSLCommerz validation failed (${response.status})`)
    }

    const validated = (await response.json()) as Record<string, unknown>
    const validatedStatus = String(validated.status ?? "").toUpperCase()

    // VALIDATED as well as VALID: the provider reports VALIDATED when the same
    // val_id has been checked before, which happens whenever the IPN and the
    // browser redirect both arrive. That is a success, not a duplicate to reject
    // — `apply_payment_result` is what makes the second one a no-op.
    if (validatedStatus !== "VALID" && validatedStatus !== "VALIDATED") {
      throw new Error(
        `SSLCommerz did not validate that payment (${validatedStatus || "no status"})`
      )
    }

    const validatedCurrency = String(
      validated.currency_type ?? validated.currency ?? ""
    ).toUpperCase()

    // `currency_amount` is the figure we asked for, in the currency we asked for;
    // `amount` is the settled value, which is BDT for every non-BDT transaction.
    // Reading `amount` for a USD order would compare a taka figure against a
    // dollar one and reject every real payment. The provider populates
    // currency_amount for BDT too, so it is the right field in both cases.
    const amountMinor = toMinorUnits(
      validated.currency_amount ?? validated.amount
    )

    if (amountMinor === null) {
      // Better to have apply_payment_result reject it than to guess. A null
      // amount cannot accidentally equal the attempt's.
      throw new Error("SSLCommerz did not report an amount for that payment")
    }

    // The bank's transaction id, which is what a refund is issued against. Read
    // from the validation response in preference to the notification: the
    // notification is the claim, the validation is the provider confirming it.
    const settlementId =
      typeof validated.bank_tran_id === "string" && validated.bank_tran_id !== ""
        ? validated.bank_tran_id
        : typeof body.bank_tran_id === "string" && body.bank_tran_id !== ""
          ? body.bank_tran_id
          : null

    return {
      providerEventId: `${transactionId}:${status}`,
      providerReference: transactionId,
      outcome: "SUCCEEDED",
      providerTransactionId: settlementId,
      amountMinor,
      currency: validatedCurrency || null,
      eventType: "sslcommerz.valid",
      payload: { notification: body, validation: validated },
    }
  },

  async createRefund(request: RefundRequest): Promise<RefundResult> {
    const { storeId, storePassword, baseUrl } = credentials()

    if (!storeId || !storePassword) {
      throw new Error("SSLCommerz is not configured")
    }

    // SSLCommerz refunds against the bank's transaction id, not the checkout
    // reference we invented, so an order whose settlement id was never recorded
    // cannot be refunded through the API at all. `request_order_refund` refuses
    // it before reaching here; this is the second lock on the same door.
    if (!request.providerTransactionId) {
      throw new Error(
        "SSLCommerz needs the bank transaction id to refund, and none was recorded"
      )
    }

    const query = new URLSearchParams({
      bank_tran_id: request.providerTransactionId,
      refund_trans_id: request.refundReference,
      refund_amount: toDecimalString(request.amountMinor),
      refund_remarks: request.reason.slice(0, 255),
      store_id: storeId,
      store_passwd: storePassword,
      format: "json",
    })

    const response = await fetch(
      `${baseUrl}/validator/api/merchantTransIDvalidationAPI.php?${query}`,
      { method: "GET", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    )

    if (!response.ok) {
      throw new Error(`SSLCommerz refund failed (${response.status})`)
    }

    const payload = (await response.json()) as Record<string, unknown>

    if (payload.APIConnect !== "DONE") {
      throw new Error(
        `SSLCommerz refused the refund (${String(payload.APIConnect ?? "no status")})`
      )
    }

    const status = String(payload.status ?? "").toLowerCase()

    if (status === "failed") {
      throw new Error(
        String(payload.errorReason ?? "").trim() ||
          "SSLCommerz could not initiate the refund"
      )
    }

    if (status !== "success" && status !== "processing") {
      throw new Error(`SSLCommerz returned an unknown refund status: ${status}`)
    }

    // Their wording for `success` is "refund request is initiated", and their
    // separate status query is what reports `refunded` once the money has
    // actually moved. `success` is treated as REFUNDED because the provider has
    // accepted it and the alternative - leaving every refund at PROCESSING with
    // nothing to settle it - would strand the order in REFUND_PENDING forever.
    //
    // `processing` is a refund they have not begun, so it is reported as
    // PROCESSING rather than REFUNDED: marking the order REFUNDED before the
    // money moved is a false statement a merchant would act on.
    //
    // `providerRefundId` is kept precisely so a reconciliation job can confirm
    // settlement later; that job is the follow-up this comment is owed.
    return {
      providerRefundId:
        typeof payload.refund_ref_id === "string"
          ? payload.refund_ref_id
          : null,
      outcome: status === "success" ? "REFUNDED" : "PROCESSING",
    }
  },
}

/**
 * This deployment's notification endpoint, for the origin the order is on.
 *
 * Derived from the order's own return URL rather than from a configured base:
 * a checkout on a merchant's hostname has to be notified on that hostname, and
 * the route is served there.
 */
/**
 * The callback URL for a payment.
 *
 * Built from the return URL's origin - the host the shopper is on - and the
 * payment context's own path. Store checkout leaves `callbackPath` unset and
 * keeps the storefront route it has always used; platform billing passes its own
 * so a subscription payment never lands on the order webhook.
 */
function webhookUrl(returnUrl: string, callbackPath?: string): string {
  try {
    const url = new URL(returnUrl)

    return `${url.origin}${callbackPath ?? `/api/v1/webhooks/payments/${SSLCOMMERZ_KEY}`}`
  } catch {
    return returnUrl
  }
}

/**
 * Adds the marker that tells the webhook route a shopper is being redirected.
 *
 * The success, failure and cancellation URLs and the IPN URL are the same route,
 * because the verification and the recording are identical for all four. The
 * marker is the only thing that separates them: with it the shopper is sent on
 * to their order, without it the provider just gets a 200 so it stops retrying.
 */
function withReturnMarker(url: string): string {
  try {
    const marked = new URL(url)

    marked.searchParams.set("gateway", "return")

    return marked.toString()
  } catch {
    return url
  }
}
