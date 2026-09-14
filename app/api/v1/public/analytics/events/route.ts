import { NextResponse, type NextRequest } from "next/server"

import { storefrontEventBatchSchema } from "@/lib/analytics/events"
import {
  clientAddress,
  countryFrom,
  deviceTypeFrom,
  referrerHostFrom,
} from "@/lib/analytics/request"
import { visitorKeyFor } from "@/lib/analytics/visitor"
import { normalizeHost } from "@/lib/storefront/host"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * The storefront analytics collector.
 *
 * Unauthenticated by necessity - it is called by a shopper's browser on a
 * merchant's own domain - so nothing it receives is trusted. The store comes
 * from the Host the request arrived on, the device, country and referrer come
 * from headers the edge set, and the payload is limited to an event name, a
 * dedup key, a timestamp and a path.
 *
 * Every response is one a beacon can ignore. There is no status a shopper could
 * act on, and no error worth showing them: analytics that fails loudly is worse
 * than analytics that misses an event (requirement 18.4).
 */

const RATE_LIMIT = 120
const RATE_WINDOW_SECONDS = 60

/** Nothing stored, nothing wrong. The beacon does not read this. */
function ignored(): NextResponse {
  return new NextResponse(null, { status: 204 })
}

export async function POST(request: NextRequest) {
  const host = normalizeHost(request.headers.get("host") ?? "")

  if (!host) {
    return ignored()
  }

  let payload: unknown

  try {
    payload = await request.json()
  } catch {
    // Only our own beacon posts here, so a malformed body is a bug rather than
    // abuse - and a 400 is the one response that makes it visible in a log.
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }

  const parsed = storefrontEventBatchSchema.safeParse(payload)

  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid event batch" }, { status: 400 })
  }

  const supabase = createServiceClient()
  const address = clientAddress(request.headers)

  // The limiter is checked before anything is written, and its failure is
  // treated as a drop rather than an error: a broken counter must not turn every
  // storefront page load into a failed request.
  const { data: allowed, error: throttleError } = await supabase.rpc(
    "consume_auth_attempt",
    {
      p_key: `analytics:${host}:${address}`,
      p_limit: RATE_LIMIT,
      p_window_seconds: RATE_WINDOW_SECONDS,
    }
  )

  if (throttleError || allowed === false) {
    if (throttleError) {
      console.error("[analytics] the rate limiter could not run:", throttleError.message)
    }

    return ignored()
  }

  const userAgent = request.headers.get("user-agent") ?? ""

  const visitorKey = await visitorKeyFor({ address, userAgent })

  if (!visitorKey) {
    // No secret to key the hash with. Recorded nothing rather than falling back
    // to an unkeyed hash of the visitor's address, which is not anonymous.
    console.error("[analytics] no hashing secret is configured; events were dropped")
    return ignored()
  }

  const { data: accepted, error } = await supabase.rpc("record_storefront_events", {
    target_hostname: host,
    events: parsed.data.events,
    event_context: {
      visitorKey,
      sessionKey: parsed.data.sessionKey,
      referrerHost: referrerHostFrom(request.headers, host),
      deviceType: deviceTypeFrom(userAgent),
      countryCode: countryFrom(request.headers),
      consent: parsed.data.consent ?? {},
    },
  })

  if (error) {
    console.error("[analytics] could not record events:", error.message)
    return ignored()
  }

  return NextResponse.json({ accepted: accepted ?? 0 }, { status: 202 })
}
