import { NextResponse, type NextRequest } from "next/server"

import { storefrontEventBatchSchema } from "@/lib/analytics/events"
import { ingestStorefrontEventBatchWith } from "@/lib/analytics/ingest"
import {
  clientAddress,
  countryFrom,
  deviceTypeFrom,
  referrerHostFrom,
} from "@/lib/analytics/request"
import { visitorKeyFor } from "@/lib/analytics/visitor"
import { withServiceTransaction } from "@/lib/db/tenant"
import { normalizeHost } from "@/lib/storefront/host"

const RATE_LIMIT = 120
const RATE_WINDOW_SECONDS = 60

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
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }

  const parsed = storefrontEventBatchSchema.safeParse(payload)

  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid event batch" }, { status: 400 })
  }

  const address = clientAddress(request.headers)
  const userAgent = request.headers.get("user-agent") ?? ""

  const visitorKey = await visitorKeyFor({ address, userAgent })

  if (!visitorKey) {
    console.error("[analytics] no hashing secret is configured; events were dropped")
    return ignored()
  }

  try {
    const outcome = await withServiceTransaction((client) =>
      ingestStorefrontEventBatchWith(client, {
        hostname: host,
        address,
        events: parsed.data.events,
        context: {
          visitorKey,
          sessionKey: parsed.data.sessionKey,
          referrerHost: referrerHostFrom(request.headers, host),
          deviceType: deviceTypeFrom(userAgent),
          countryCode: countryFrom(request.headers),
          consent: parsed.data.consent ?? {},
        },
        limit: RATE_LIMIT,
        windowSeconds: RATE_WINDOW_SECONDS,
      })
    )

    if (outcome.accepted === null) {
      return ignored()
    }

    return NextResponse.json({ accepted: outcome.accepted }, { status: 202 })
  } catch (error) {
    console.error(
      "[analytics] could not process events:",
      error instanceof Error ? error.message : String(error)
    )
    return ignored()
  }
}
