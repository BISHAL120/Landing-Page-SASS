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
 * A stand-in payment provider for development and testing.
 *
 * It exists so the whole checkout path can be exercised before a real gateway is
 * chosen: the shopper is sent to a page this app serves, which looks like a
 * provider's hosted page, and the outcome is applied through exactly the same
 * function a real provider's webhook will call. Nothing about the order or
 * payment state machine is simulated — only the provider is.
 *
 * It cannot be used to mark a real order paid. Three things stop that, and they
 * are deliberately independent:
 *
 *   1. `lib/payments/registry.ts` does not return a test provider in production,
 *      so no attempt can be created with this key there.
 *   2. The callback route refuses a result whose attempt names a test provider
 *      unless test payments are explicitly enabled for this environment.
 *   3. `apply_payment_result` still checks the amount against the attempt, so a
 *      forged callback cannot pay a different figure than the order's.
 *
 * There is no signature to verify. A browser-side page cannot hold a secret, so
 * inventing one would be theatre; the guard that matters is that this provider is
 * unreachable outside development.
 */

export const TEST_GATEWAY_KEY = "test_gateway"

/** Where the simulated hosted page lives. Absolute, because a provider's page is
 *  on the provider's own origin - which, for a test gateway, is this app. */
function gatewayOrigin(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "")
}

export const testGateway: PaymentProvider = {
  key: TEST_GATEWAY_KEY,
  label: "Test gateway",
  isTest: true,

  async createSession(intent: PaymentIntent): Promise<PaymentSession> {
    const origin = gatewayOrigin()

    if (!origin) {
      throw new Error(
        "NEXT_PUBLIC_SITE_URL is not set, so the test gateway has nowhere to send the shopper."
      )
    }

    // The one thing this adapter does with the intent: refuse a request that
    // could not describe a real payment. A provider handed a zero amount or no
    // return address should fail loudly rather than render a page that takes
    // nothing and strands the shopper.
    if (intent.amountMinor <= 0 || !intent.currency) {
      throw new Error("The test gateway was asked to collect nothing")
    }

    if (!intent.returnUrl) {
      throw new Error("The test gateway needs somewhere to send the shopper back")
    }

    // The reference is what ties the callback back to this attempt. It is random
    // rather than derived, so it cannot be guessed or confused with an attempt id.
    const providerReference = `test_${crypto.randomUUID()}`

    const redirectUrl = new URL(`${origin}/payments/test`)
    redirectUrl.searchParams.set("reference", providerReference)

    // Which callback the simulated page should settle against. Unset for store
    // checkout, which keeps its own route; platform billing passes its own, so a
    // subscription payment is never applied through the order path.
    if (intent.callbackPath) {
      redirectUrl.searchParams.set("callback", intent.callbackPath)
    }

    return { providerReference, redirectUrl: redirectUrl.toString() }
  },

  async verifyWebhook(request: WebhookRequest): Promise<PaymentResult> {
    let body: unknown

    try {
      body = JSON.parse(request.rawBody)
    } catch {
      throw new Error("The test gateway callback was not valid JSON")
    }

    const source = (body ?? {}) as Record<string, unknown>

    const reference =
      typeof source.reference === "string" ? source.reference : ""
    const outcome = typeof source.outcome === "string" ? source.outcome : ""

    if (!reference) {
      throw new Error("The test gateway callback is missing its reference")
    }

    if (
      outcome !== "SUCCEEDED" &&
      outcome !== "FAILED" &&
      outcome !== "CANCELLED" &&
      outcome !== "EXPIRED"
    ) {
      throw new Error("The test gateway callback named an unknown outcome")
    }

    // One id per (reference, outcome). A repeated click produces the same event
    // id, so the deduplication in apply_payment_result absorbs it instead of
    // recording a second payment event.
    const providerEventId = `${reference}:${outcome}`

    // Amount and currency are left null and filled in by the callback route from
    // the attempt row itself. A real provider reports what it actually collected,
    // and comparing that against our own row is the check that catches a gateway
    // taking a different figure (or a forged callback). The test gateway has no
    // independent knowledge of the amount - it is us - so there is nothing for it
    // to report and the comparison is satisfied by construction rather than by
    // verification. The order total is still not client-supplied at any point:
    // create_order derived it from the product.
    return {
      providerEventId,
      providerReference: reference,
      outcome,
      // Synthetic, because this gateway has no bank behind it. Present so the
      // refund path can be exercised locally: a null here would make every test
      // refund refuse for the same reason a real unrecorded settlement does.
      providerTransactionId: `testsettlement_${reference}`,
      amountMinor: null,
      currency: null,
      eventType: `test.payment.${outcome.toLowerCase()}`,
      payload: source,
    }
  },

  /**
   * Refunds immediately.
   *
   * Present so the refund flow can be exercised end to end without a provider
   * account - the same reason this gateway exists at all. It records nothing:
   * the refund row and the order transition are the platform's, and they are
   * what the tests are checking.
   */
  async createRefund(request: RefundRequest): Promise<RefundResult> {
    if (request.amountMinor <= 0) {
      throw new Error("The test gateway was asked to refund nothing")
    }

    return {
      providerRefundId: `testrefund_${crypto.randomUUID()}`,
      outcome: "REFUNDED",
    }
  },
}
