import { rpc } from "../db/query"
import { consumeMessages, settleEvent } from "./consume.ts"
import type {
  DispatchResult,
  EventsClient,
  OutboxEvent,
  OutboxSend,
} from "./outbox.ts"

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function dispatchPendingOutbox({
  client,
  send,
  limit = 20,
}: {
  client: EventsClient
  send?: OutboxSend
  limit?: number
}): Promise<DispatchResult> {
  let events: OutboxEvent[]

  try {
    events = await rpc<OutboxEvent>(client, "claim_outbox_events", [limit])
  } catch (error) {
    console.error("[outbox] could not claim events:", messageOf(error))
    return { claimed: 0, inline: false }
  }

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

  console.error("[outbox] could not publish batch:", published.error)

  for (const event of events) {
    await settleEvent(client, event, { ok: false, error: published.error })
  }

  return { claimed: events.length, inline: false }
}
