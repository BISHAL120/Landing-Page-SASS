import { consumeMessages, settleEvent } from "./consume"
import type {
  DispatchResult,
  EventsClient,
  OutboxEvent,
  OutboxSend,
} from "./outbox"

/**
 * Moves claimed outbox rows onto the transport.
 *
 * The outbox is the queue of record and the database owns retrying, so this is
 * a publisher and nothing more: claim a batch, hand it over, and let the
 * consumer settle each row. What it must never do is claim rows it cannot
 * deliver - a row claimed and then dropped would burn one of its five attempts
 * without anyone having tried.
 *
 * With no `send` (plain `next dev`, where no queue binding exists) the batch is
 * consumed in-process instead, so local development exercises the same handlers
 * the deployed consumer runs.
 */
export async function dispatchPendingOutbox({
  client,
  send,
  limit = 20,
}: {
  client: EventsClient
  send?: OutboxSend
  limit?: number
}): Promise<DispatchResult> {
  const { data, error } = await client.rpc("claim_outbox_events", {
    p_limit: limit,
  })

  if (error) {
    console.error("[outbox] could not claim events:", error.message)
    return { claimed: 0, inline: false }
  }

  const events = (data ?? []) as OutboxEvent[]

  if (events.length === 0) {
    return { claimed: 0, inline: false }
  }

  if (!send) {
    await consumeMessages(client, events)
    return { claimed: events.length, inline: true }
  }

  const published = await send(events)

  if (published.ok) {
    return { claimed: events.length, inline: false }
  }

  // The transport refused the batch, so nothing was delivered. Settling each row
  // as failed puts it back with the normal backoff (rather than leaving it
  // PROCESSING until the lease lapses), and keeps the attempt ceiling honest.
  console.error("[outbox] could not publish batch:", published.error)

  for (const event of events) {
    await settleEvent(client, event, { ok: false, error: published.error })
  }

  return { claimed: events.length, inline: false }
}
