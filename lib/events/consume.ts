import { rpc, type QueryClient } from "../db/query"
import { handleEmailEvent } from "./handlers/email.ts"
import {
  OUTBOX_TOPICS,
  type ConsumeResult,
  type EventsClient,
  type HandlerResult,
  type OutboxEvent,
} from "./outbox.ts"

const EMAIL_TOPICS = new Set<string>(Object.values(OUTBOX_TOPICS))

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function settleEvent(
  client: EventsClient,
  event: OutboxEvent,
  result: HandlerResult
): Promise<boolean> {
  try {
    await rpc<OutboxEvent>(client, "settle_outbox_event", [
      event.id,
      result.ok,
      result.ok ? null : result.error,
    ])

    return true
  } catch (error) {
    console.error(`[outbox] could not settle ${event.id}:`, messageOf(error))
    return false
  }
}

export async function consumeMessages(
  client: QueryClient,
  messages: OutboxEvent[]
): Promise<ConsumeResult> {
  let handled = 0
  let failed = 0
  let skipped = 0

  for (const event of messages) {
    if (!EMAIL_TOPICS.has(event.topic)) {
      console.warn(`[outbox] no handler for topic ${event.topic}`)
      await settleEvent(client, event, { ok: true })
      skipped += 1
      continue
    }

    const result = await handleEmailEvent(client, event)
    const settled = await settleEvent(client, event, result)

    if (result.ok) {
      handled += 1
    } else {
      failed += 1
      console.error(
        `[outbox] delivery failed for ${event.topic}${settled ? "" : " (and could not be recorded)"}:`,
        result.error
      )
    }
  }

  return { handled, failed, skipped }
}
