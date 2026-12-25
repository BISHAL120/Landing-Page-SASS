import { NextResponse, type NextRequest } from "next/server"

import { deliverPendingConversionsWith } from "@/lib/conversions/deliver"
import { databaseError } from "@/lib/db/errors"
import { withServiceTransaction } from "@/lib/db/tenant"
import { consumeMessages } from "@/lib/events/consume"
import { isOutboxEvent } from "@/lib/events/outbox"
import { createLogger, newRequestId } from "@/lib/observability/log"
import { isAuthorizedInternalRequest } from "@/lib/observability/secret"

/**
 * Internal drain endpoint for the Cloudflare events consumer.
 *
 * Cloudflare Workers cannot open the TCP sockets the Node pg driver needs for
 * Neon, so the worker does not talk to Postgres directly. It forwards the
 * claimed outbox batch here over HTTP (secret-gated like the other internal
 * routes), and this route settles the outbox rows and drains due conversion
 * deliveries inside a service transaction on the VPS app process.
 */
export async function POST(request: NextRequest) {
  const log = createLogger({
    component: "events.consumer",
    requestId: request.headers.get("cf-ray") ?? newRequestId(),
  })

  if (!isAuthorizedInternalRequest(request)) {
    return new NextResponse("Not found", { status: 404 })
  }

  let payload: unknown

  try {
    payload = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }

  const rawEvents =
    typeof payload === "object" && payload !== null
      ? (payload as { events?: unknown }).events
      : undefined

  if (!Array.isArray(rawEvents)) {
    return NextResponse.json({ error: "Expected an events array" }, { status: 400 })
  }

  const events = rawEvents.filter(isOutboxEvent)
  const dropped = rawEvents.length - events.length

  try {
    const outcome = await withServiceTransaction(async (client) => {
      const result = events.length > 0
        ? await consumeMessages(client, events)
        : { handled: 0, failed: 0, skipped: 0 }

      const conversions = await deliverPendingConversionsWith(client)

      return { result, conversions }
    })

    log.info("outbox batch consumed", {
      handled: outcome.result.handled,
      failed: outcome.result.failed,
      skipped: outcome.result.skipped,
      dropped,
      conversionsClaimed: outcome.conversions.claimed,
      conversionsDelivered: outcome.conversions.delivered,
      conversionsFailed: outcome.conversions.failed,
    })

    return NextResponse.json({
      ...outcome.result,
      dropped,
      conversions: outcome.conversions,
    })
  } catch (error) {
    const info = databaseError(error)
    log.failure("could not consume the outbox batch", error)

    return NextResponse.json(
      { error: info.message },
      { status: 500 }
    )
  }
}
