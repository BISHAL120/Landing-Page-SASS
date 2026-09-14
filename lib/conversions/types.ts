/**
 * The conversion provider contract (requirement 18.4).
 *
 * Meta is the only adapter for MVP, but nothing in the order, checkout or page
 * path may know that. The delivery worker hands an adapter an already-built,
 * provider-neutral event and the merchant's own credentials; the adapter
 * translates. Adding TikTok Events API later is a new adapter and a new
 * `conversion_provider` value, not a change to how a Purchase is produced.
 */

/** The conversion names this platform emits, matching the database enum. */
export const CONVERSION_EVENT_NAMES = [
  "PAGE_VIEW",
  "VIEW_CONTENT",
  "ADD_TO_CART",
  "INITIATE_CHECKOUT",
  "PURCHASE",
] as const

export type ConversionEventName = (typeof CONVERSION_EVENT_NAMES)[number]

export type ConversionProviderKey = "META"

/**
 * Matching identifiers, already normalized and hashed by the adapter.
 *
 * The database and the event log never hold these - they are computed from the
 * order at send time and exist only for the duration of the request.
 */
export type MatchedUserData = {
  email?: string | null
  phone?: string | null
  firstName?: string | null
  lastName?: string | null
  externalId?: string | null
  clientIpAddress?: string | null
  clientUserAgent?: string | null
}

/** One conversion, ready to send. Provider-neutral by construction. */
export type ConversionSend = {
  /** The stable id shared with the browser copy, for provider deduplication. */
  eventId: string
  name: ConversionEventName
  occurredAt: Date
  /** Where it happened, as an absolute URL from trusted server state. */
  sourceUrl: string | null
  valueMinor: number | null
  currency: string | null
  orderId: string | null
  userData: MatchedUserData
}

/** The merchant's own credentials, decrypted only for the send. */
export type ConversionCredentials = {
  pixelId: string
  token: string
  testEventCode: string | null
}

export type ConversionSendResult =
  | { ok: true; response: unknown }
  | { ok: false; error: string }

export type ConversionProvider = {
  key: ConversionProviderKey
  label: string
  send(
    credentials: ConversionCredentials,
    event: ConversionSend
  ): Promise<ConversionSendResult>
}
