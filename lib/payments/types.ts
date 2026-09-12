/**
 * The payment provider contract.
 *
 * Requirement 16.1: every gateway implements the same operations, and
 * provider-specific payloads never reach the order or subscription logic. What
 * lives here is the vocabulary; the adapters translate.
 *
 * The split that matters is between *creating a payment* and *believing a
 * result*. Creating one returns a URL to send the shopper to. Believing one only
 * ever happens through a verified server-side call — never through the browser
 * arriving back on the return URL, which a shopper can type in.
 */

/** What the platform asks a provider to collect. */
export type PaymentIntent = {
  /** Our attempt id, for the provider's metadata and our reconciliation. */
  attemptId: string
  amountMinor: number
  currency: string
  /** A short human-readable line, shown on the provider's page. */
  description: string
  /** Where the provider sends the shopper once it is done. */
  returnUrl: string
  /**
   * Where the provider sends the shopper if they back out. Optional: many
   * providers reuse the return URL and report the outcome instead.
   */
  cancelUrl?: string
  /** Stable idempotency key, so a retried create does not open two payments. */
  idempotencyKey: string
}

/** A payment the provider has agreed to collect. */
export type PaymentSession = {
  /** The provider's own identifier for this payment. */
  providerReference: string
  /** Where to send the shopper. Absolute. */
  redirectUrl: string
}

export type PaymentOutcome = "SUCCEEDED" | "FAILED" | "CANCELLED" | "EXPIRED"

/**
 * A verified result, normalized.
 *
 * `amountMinor` and `currency` are what the provider says it collected, which is
 * compared against our own attempt before anything is applied. A provider that
 * reports a different figure is rejected rather than trusted, so these are
 * nullable: a provider that cannot report an amount must not cause the
 * comparison to pass by default.
 */
export type PaymentResult = {
  /** The provider's delivery id. Deduplication depends on it being stable. */
  providerEventId: string
  /** Which of our attempts this concerns. */
  providerReference: string
  outcome: PaymentOutcome
  amountMinor: number | null
  currency: string | null
  eventType: string | null
  /** Stored for the audit trail. Never trusted for status. */
  payload: unknown
}

export type WebhookRequest = {
  rawBody: string
  headers: Headers
}

export type PaymentProvider = {
  /** Stable key stored on the attempt row. */
  key: string
  label: string
  /**
   * True for a development stand-in.
   *
   * The registry refuses to hand out a test provider in production, and the
   * callback route refuses to apply a result for one, so a test gateway cannot
   * be a way to mark a real order paid.
   */
  isTest: boolean
  /**
   * Opens a payment and returns where to send the shopper.
   *
   * Throwing is expected on a provider failure; the caller turns that into a
   * message rather than an order that looks paid.
   */
  createSession(intent: PaymentIntent): Promise<PaymentSession>
  /**
   * Verifies a callback and normalizes it.
   *
   * Asynchronous because verification is not a signature check for every
   * provider. SSLCommerz, for one, does not sign its notifications at all: the
   * only proof that a payment is real is calling its validation API and being
   * told so. A shape that could only verify locally would have forced that call
   * into the route, where it would be the one thing easy to forget.
   *
   * Must throw when the notification cannot be trusted. Returning a result is an
   * assertion that the provider really collected this money.
   */
  verifyWebhook(request: WebhookRequest): Promise<PaymentResult>
}
