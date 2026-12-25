import { constantTimeEquals } from "../observability/secret"
import type {
  PaymentIntent,
  PaymentProvider,
  PaymentResult,
  PaymentSession,
  WebhookRequest,
} from "./types"

/**
 * UddoktaPay, hosted checkout (checkout-v2).
 *
 * https://uddoktapay.readme.io/
 *
 * UddoktaPay is self-hosted per merchant: there is no shared sandbox host and
 * no documented default key. The base URL is the merchant's own installation
 * and the API key comes from its panel, so both have to be configured or the
 * provider is simply absent from the registry. A default here would be a
 * default someone else controls.
 *
 * The shape of the integration, and the three things that are easy to get
 * wrong:
 *
 * 1. **There is no invoice id until after payment.** checkout-v2 returns only a
 *    `payment_url`; the `invoice_id` is minted by the provider when the shopper
 *    actually pays, and arrives later on the redirect and the webhook. The
 *    webhook route finds the attempt by `provider_reference`, so we generate
 *    that reference ourselves and carry it in `metadata` - which the provider
 *    hands back on verification. Without it there is nothing to match the
 *    payment to.
 *
 * 2. **The notification is not proof.** The webhook carries our API key in a
 *    header, but that only says who sent the request, not that money moved; the
 *    browser redirect carries no header at all. The only evidence is the
 *    server-side `verify-payment` call, made with the invoice id and our key.
 *    Everything returned below comes from that response, never from the body
 *    that triggered it.
 *
 * 3. **Only COMPLETED is a final result.** UddoktaPay reports PENDING while a
 *    payment is in flight and has no FAILED/CANCELLED status to report. A
 *    non-final status is thrown rather than mapped to a guess: inventing a
 *    failure would close an order that may still be paid.
 *
 * Refunds are deliberately not implemented. The refund endpoint exists, but its
 * documented responses are unreliable (an empty object is a normal answer), so
 * there is no way to tell an accepted refund from a lost one. `createRefund` is
 * optional on the contract and the dashboard reports refunds as unavailable
 * rather than offering a button that cannot know what happened.
 */

export const UDDOKTAPAY_KEY = "uddoktapay"

/** How long to wait on the provider before giving up. */
const REQUEST_TIMEOUT_MS = 20_000

/** The metadata keys that tie a verified payment back to our attempt. */
const METADATA_REFERENCE_KEY = "provider_reference"
const METADATA_ATTEMPT_KEY = "attempt_id"

type Credentials = {
  baseUrl: string
  apiKey: string
}

function credentials(): Credentials {
  // Trimmed, and the base URL's trailing slash removed so the endpoint paths
  // below do not end up with a double slash. No defaults: an unset value means
  // the provider is not configured, not that it points somewhere convenient.
  const baseUrl = (process.env.UDDOKTAPAY_BASE_URL ?? "")
    .trim()
    .replace(/\/+$/, "")
  const apiKey = (process.env.UDDOKTAPAY_API_KEY ?? "").trim()

  return { baseUrl, apiKey }
}

/** True when this deployment can take money through UddoktaPay. */
export function uddoktapayConfigured(): boolean {
  const { baseUrl, apiKey } = credentials()

  return baseUrl !== "" && apiKey !== ""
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

/**
 * The provider's decimal amount back to minor units, without floating point.
 *
 * `Math.round(Number("0.01") * 100)` happens to work for small values, but the
 * multiplication is the same binary-float step that turns 19.90 into
 * 19.899999999999999. Splitting the string at the decimal point keeps every
 * digit an integer. A number is normalised to two decimals first because JSON
 * may deliver the amount either way.
 */
function toMinorUnits(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      return null
    }

    value = value.toFixed(2)
  }

  if (typeof value !== "string") {
    return null
  }

  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim())

  if (!match) {
    return null
  }

  const fractionRaw = match[2] ?? ""

  // More than two decimals is only acceptable when the extra digits are zeros;
  // anything else cannot be represented in minor units without rounding, and
  // rounding a provider's figure is exactly what this function exists to avoid.
  if (fractionRaw.length > 2 && /[1-9]/.test(fractionRaw.slice(2))) {
    return null
  }

  const whole = Number(match[1])
  const fraction = Number(fractionRaw.slice(0, 2).padEnd(2, "0"))
  const minor = whole * 100 + fraction

  return Number.isSafeInteger(minor) ? minor : null
}

/**
 * A reference that fits the provider's 30-character limit.
 *
 * Ours, not theirs, because checkout-v2 does not return an invoice id. The
 * value travels in `metadata` and comes back on verification, which is how the
 * webhook route finds the attempt. A uuid would be 36 characters and rejected.
 */
function newProviderReference(): string {
  const random = crypto.randomUUID().replace(/-/g, "")

  return `BK${Date.now().toString(36).toUpperCase()}${random.slice(0, 16).toUpperCase()}`
}

type Notification = Record<string, unknown>

/**
 * The provider posts JSON from its webhook and form-urlencoded from the
 * browser redirect. Read JSON first and fall back to the form, so both arrive
 * at the same `invoice_id`.
 */
function parseNotification(rawBody: string): Notification {
  try {
    const parsed: unknown = JSON.parse(rawBody)

    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Notification

      if (typeof record.invoice_id === "string" && record.invoice_id.trim() !== "") {
        return record
      }
    }
  } catch {
    // Not JSON - the browser redirect posts a form.
  }

  const params = new URLSearchParams(rawBody)
  const result: Notification = {}

  for (const [key, value] of params.entries()) {
    result[key] = value
  }

  return result
}

async function readJson(response: Response): Promise<Notification | null> {
  try {
    const parsed: unknown = await response.json()

    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Notification
    }
  } catch {
    // A non-JSON body is treated as no payload; the status code and the missing
    // fields are what the caller reports.
  }

  return null
}

/** The provider's own explanation, when it sent one. */
function providerMessage(payload: Notification | null): string {
  if (!payload) {
    return ""
  }

  for (const key of ["message", "error", "detail"]) {
    const value = payload[key]

    if (typeof value === "string" && value.trim() !== "") {
      return value.trim()
    }
  }

  return ""
}

export const uddoktapay: PaymentProvider = {
  key: UDDOKTAPAY_KEY,
  label: "bKash, Nagad, Rocket or bank",
  isTest: false,

  async createSession(intent: PaymentIntent): Promise<PaymentSession> {
    const { baseUrl, apiKey } = credentials()

    if (!baseUrl || !apiKey) {
      throw new Error("UddoktaPay is not configured")
    }

    if (intent.amountMinor <= 0) {
      throw new Error("UddoktaPay was asked to collect nothing")
    }

    // checkout-v2 is BDT-only. Refusing here is clearer than letting the
    // provider reject the amount or, worse, convert it at a rate we never
    // agreed to.
    if (intent.currency !== "BDT") {
      throw new Error(`UddoktaPay only collects BDT, not ${intent.currency}`)
    }

    const providerReference = newProviderReference()

    // Where the provider sends the shopper, and where it sends its own
    // notification, are both the webhook route - not the order page.
    //
    // The marker is what tells the route a browser is following it (redirect to
    // the order) rather than a server-to-server webhook (just acknowledge it).
    // The webhook URL deliberately has no marker: it is the provider calling us,
    // and a redirect there would be meaningless.
    const notificationUrl = webhookUrl(intent.returnUrl, intent.callbackPath)

    const body = {
      // The intent carries no customer identity; the provider requires both
      // fields, so neutral placeholders stand in, the same way SSLCommerz does.
      full_name: "Online shopper",
      email: "shopper@example.com",
      amount: toDecimalString(intent.amountMinor),
      // The reference is the only thing that survives to verification and ties
      // the payment back to the attempt; the attempt id is kept alongside it for
      // reconciliation in the provider's panel.
      metadata: {
        [METADATA_REFERENCE_KEY]: providerReference,
        [METADATA_ATTEMPT_KEY]: intent.attemptId,
      },
      redirect_url: withReturnMarker(notificationUrl),
      return_type: "POST",
      cancel_url: intent.cancelUrl ?? intent.returnUrl,
      webhook_url: notificationUrl,
    }

    const response = await fetch(`${baseUrl}/api/checkout-v2`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "RT-UDDOKTAPAY-API-KEY": apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    const payload = await readJson(response)

    if (!response.ok) {
      const message = providerMessage(payload)

      throw new Error(
        `UddoktaPay session request failed (${response.status})${message ? `: ${message}` : ""}`
      )
    }

    if (
      payload?.status !== true ||
      typeof payload.payment_url !== "string" ||
      payload.payment_url.trim() === ""
    ) {
      throw new Error(
        providerMessage(payload) || "UddoktaPay refused to open a session"
      )
    }

    return {
      providerReference,
      redirectUrl: payload.payment_url,
    }
  },

  async verifyWebhook(request: WebhookRequest): Promise<PaymentResult> {
    const { baseUrl, apiKey } = credentials()

    if (!baseUrl || !apiKey) {
      throw new Error("UddoktaPay is not configured")
    }

    // The webhook carries our key in a header; the browser redirect does not.
    // When the header is present it has to match, compared in constant time so
    // a rejection does not leak how much of the key was guessed. Its absence is
    // not a rejection: the redirect is a real path, and the verification call
    // below is what actually proves the payment.
    const presentedKey = request.headers.get("RT-UDDOKTAPAY-API-KEY")

    if (presentedKey !== null && !constantTimeEquals(apiKey, presentedKey)) {
      throw new Error("UddoktaPay notification carried a different API key")
    }

    const body = parseNotification(request.rawBody)
    const rawInvoiceId = body.invoice_id
    const invoiceId =
      typeof rawInvoiceId === "string" ? rawInvoiceId.trim() : ""

    if (!invoiceId) {
      throw new Error("UddoktaPay notification is missing its invoice id")
    }

    // The step that makes this trustworthy. Everything above is a claim made by
    // whoever sent the request; this is the provider answering for itself.
    const response = await fetch(`${baseUrl}/api/verify-payment`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "RT-UDDOKTAPAY-API-KEY": apiKey,
      },
      body: JSON.stringify({ invoice_id: invoiceId }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    const verified = await readJson(response)

    if (!response.ok) {
      const message = providerMessage(verified)

      throw new Error(
        `UddoktaPay verification failed (${response.status})${message ? `: ${message}` : ""}`
      )
    }

    if (!verified || !verified.status) {
      throw new Error("UddoktaPay did not confirm that payment")
    }

    const verifiedStatus = String(verified.status).toUpperCase()

    // Only COMPLETED is final. PENDING (and anything else) is thrown rather
    // than mapped to FAILED or CANCELLED: the provider cannot report those, and
    // closing an order that may still be paid is worse than waiting.
    if (verifiedStatus !== "COMPLETED") {
      throw new Error(
        `UddoktaPay has not completed that payment (${verifiedStatus})`
      )
    }

    // The verification was asked about one invoice; a response naming another
    // is not an answer to our question.
    if (
      verified.invoice_id !== undefined &&
      verified.invoice_id !== null &&
      String(verified.invoice_id) !== invoiceId
    ) {
      throw new Error("UddoktaPay verified a different invoice")
    }

    const metadata = verified.metadata

    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
      throw new Error("UddoktaPay verification is missing its metadata")
    }

    const reference = (metadata as Notification)[METADATA_REFERENCE_KEY]

    if (typeof reference !== "string" || reference.trim() === "") {
      throw new Error("UddoktaPay verification is missing its payment reference")
    }

    const amountMinor = toMinorUnits(verified.amount)

    if (amountMinor === null) {
      // Better to have apply_payment_result reject it than to guess. A null
      // amount cannot accidentally equal the attempt's.
      throw new Error("UddoktaPay did not report an amount for that payment")
    }

    return {
      // The invoice id is stable across the redirect and the webhook, so a
      // second delivery deduplicates in apply_payment_result.
      providerEventId: invoiceId,
      providerReference: reference,
      outcome: "SUCCEEDED",
      // The provider's settlement id when it reports one; the invoice id is
      // the fallback a refund or panel lookup can still use.
      providerTransactionId:
        typeof verified.transaction_id === "string" &&
        verified.transaction_id.trim() !== ""
          ? verified.transaction_id
          : invoiceId,
      amountMinor,
      currency: "BDT",
      eventType: verifiedStatus,
      payload: verified,
    }
  },
}

/**
 * The callback URL for a payment.
 *
 * Built from the return URL's origin - the host the shopper is on - and the
 * payment context's own path. Store checkout leaves `callbackPath` unset and
 * keeps the storefront route; platform billing passes its own so a subscription
 * payment never lands on the order webhook.
 */
function webhookUrl(returnUrl: string, callbackPath?: string): string {
  try {
    const url = new URL(returnUrl)

    return `${url.origin}${callbackPath ?? `/api/v1/webhooks/payments/${UDDOKTAPAY_KEY}`}`
  } catch {
    return returnUrl
  }
}

/**
 * Adds the marker that tells the webhook route a shopper is being redirected.
 *
 * The redirect URL and the webhook URL are the same route, because the
 * verification and the recording are identical for both. The marker is the only
 * thing that separates them: with it the shopper is sent on to their order,
 * without it the provider just gets a 200 so it stops retrying.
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
