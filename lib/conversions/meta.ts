import { hashMatched, normalizePhone, normalizeText } from "./hash"
import type {
  ConversionCredentials,
  ConversionEventName,
  ConversionProvider,
  ConversionSend,
  ConversionSendResult,
  MatchedUserData,
} from "./types"

/**
 * The Meta Conversions API adapter.
 *
 * Meta's vocabulary is confined to this file. The delivery worker hands it a
 * neutral event; the translation to `event_name` / `action_source` /
 * `custom_data`, and the hashing Meta requires, happen here and nowhere else.
 *
 * The access token is passed as a query parameter because that is the only
 * shape the Graph API accepts for this endpoint. It is never logged, never put
 * in an error message, and never stored on the delivery row - the failures an
 * operator reads come from `error.message` and the HTTP status.
 */

const GRAPH_VERSION = "v21.0"
const REQUEST_TIMEOUT_MS = 15_000

const META_EVENT_NAMES: Record<ConversionEventName, string> = {
  PAGE_VIEW: "PageView",
  VIEW_CONTENT: "ViewContent",
  ADD_TO_CART: "AddToCart",
  INITIATE_CHECKOUT: "InitiateCheckout",
  PURCHASE: "Purchase",
}

/**
 * Builds `user_data` with the normalization and hashing Meta specifies.
 *
 * `em`, `ph`, `fn`, `ln` and `external_id` are hashed; a raw value there is
 * rejected by Meta. `client_ip_address` and `client_user_agent` are the
 * exception - Meta wants those verbatim for the server-side match - so they are
 * passed through only when the caller already has them from the request.
 */
async function buildUserData(userData: MatchedUserData): Promise<Record<string, unknown>> {
  const entries: Record<string, unknown> = {}

  const email = await hashMatched(userData.email ?? null, normalizeText)
  if (email) {
    entries.em = [email]
  }

  const phone = await hashMatched(userData.phone ?? null, normalizePhone)
  if (phone) {
    entries.ph = [phone]
  }

  const firstName = await hashMatched(userData.firstName ?? null, normalizeText)
  if (firstName) {
    entries.fn = [firstName]
  }

  const lastName = await hashMatched(userData.lastName ?? null, normalizeText)
  if (lastName) {
    entries.ln = [lastName]
  }

  const externalId = await hashMatched(userData.externalId ?? null, normalizeText)
  if (externalId) {
    entries.external_id = [externalId]
  }

  if (userData.clientIpAddress) {
    entries.client_ip_address = userData.clientIpAddress
  }

  if (userData.clientUserAgent) {
    entries.client_user_agent = userData.clientUserAgent
  }

  return entries
}

/**
 * The money and identity of the conversion.
 *
 * `value` is major units, as Meta expects; the platform stores minor units, so
 * the division happens once, here. The order id is carried so a merchant can
 * reconcile a conversion against an order.
 */
function buildCustomData(event: ConversionSend): Record<string, unknown> | undefined {
  const custom: Record<string, unknown> = {}

  if (typeof event.valueMinor === "number") {
    custom.value = event.valueMinor / 100
  }

  if (event.currency) {
    custom.currency = event.currency
  }

  if (event.orderId) {
    custom.order_id = event.orderId
  }

  return Object.keys(custom).length > 0 ? custom : undefined
}

/** Meta's own error message, or the HTTP status when it gives none. */
function providerError(status: number, body: unknown): string {
  const error = (body as { error?: { message?: unknown } } | null)?.error
  const message = typeof error?.message === "string" ? error.message : "Request failed"

  return `Meta ${status}: ${message}`
}

async function send(
  credentials: ConversionCredentials,
  event: ConversionSend
): Promise<ConversionSendResult> {
  const payload = {
    data: [
      {
        event_name: META_EVENT_NAMES[event.name],
        event_time: Math.floor(event.occurredAt.getTime() / 1000),
        // The shared id. This is what makes Meta collapse the browser pixel's
        // copy and this server copy into one conversion.
        event_id: event.eventId,
        action_source: "website",
        ...(event.sourceUrl ? { event_source_url: event.sourceUrl } : {}),
        user_data: await buildUserData(event.userData),
        ...(buildCustomData(event) ? { custom_data: buildCustomData(event) } : {}),
      },
    ],
    ...(credentials.testEventCode ? { test_event_code: credentials.testEventCode } : {}),
  }

  const url =
    `https://graph.facebook.com/${GRAPH_VERSION}/` +
    `${encodeURIComponent(credentials.pixelId)}/events` +
    `?access_token=${encodeURIComponent(credentials.token)}`

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    const text = await response.text()

    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      // A non-JSON body is reported through the status below; the body itself
      // is not surfaced because it can echo request content.
      parsed = null
    }

    if (!response.ok) {
      return { ok: false, error: providerError(response.status, parsed) }
    }

    // Only the safe fields are kept. The response carries no token, but it is
    // narrowed rather than stored whole so a future field cannot leak either.
    const safe = parsed as { events_received?: unknown; fbtrace_id?: unknown } | null

    return {
      ok: true,
      response: {
        events_received:
          typeof safe?.events_received === "number" ? safe.events_received : null,
        fbtrace_id: typeof safe?.fbtrace_id === "string" ? safe.fbtrace_id : null,
      },
    }
  } catch (error) {
    // A timeout or a network fault is retryable, and is reported as such.
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export const metaConversionProvider: ConversionProvider = {
  key: "META",
  label: "Meta",
  send,
}
