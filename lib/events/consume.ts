import { handleEmailEvent } from "./handlers/email"
import {
  OUTBOX_TOPICS,
  type ConsumeResult,
  type EventsClient,
  type HandlerResult,
  type OutboxEvent,
} from "./outbox"

/**
 * The topics this consumer knows how to deliver.
 *
 * Driven off `OUTBOX_TOPICS` rather than a second hand-written list, so adding a
 * topic to the constants and a case to the email copy is enough to route it.
 */
const EMAIL_TOPICS = new Set<string>(Object.values(OUTBOX_TOPICS))

/**
 * Records the outcome of one event against its outbox row.
 *
 * The lease taken by `claim_outbox_events` is what makes this safe to call
 * anywhere: a row is PROCESSING until it is settled, and comes back on its own
 * if the process dies first. `settle_outbox_event` owns the retry decision -
 * backoff, and dead-lettering at the attempt ceiling.
 */
export async function settleEvent(
  client: EventsClient,
  event: OutboxEvent,
  result: HandlerResult
): Promise<boolean> {
  const { error } = await client.rpc("settle_outbox_event", {
    p_event_id: event.id,
    p_delivered: result.ok,
    p_error: result.ok ? undefined : result.error,
  })

  if (error) {
    // Not fatal: the row is still PROCESSING, so an expired lease returns it to
    // the next claim. Logged because the alternative is a queue that silently
    // stops draining.
    console.error(`[outbox] could not settle ${event.id}:`, error.message)
    return false
  }

  return true
}

/**
 * Handles a claimed batch and settles each row.
 *
 * Never throws. A provider outage is a failed event, not a failed batch - if
 * this threw, the queue would redeliver rows whose outcome was already recorded,
 * and the retry that matters would be the one the database owns.
 */
export async function consumeMessages(
  client: EventsClient,
  messages: OutboxEvent[]
): Promise<ConsumeResult> {
  let handled = 0
  let failed = 0
  let skipped = 0

  for (const event of messages) {
    if (!EMAIL_TOPICS.has(event.topic)) {
      // Nothing to say, so there is nothing to retry either. Marked delivered so
      // it stops coming back, and logged because the gap is the missing case in
      // the handler table.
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
      // A settle that failed leaves the row for the next claim, so this is a
      // retry rather than a loss - but it is worth saying out loud.
      console.error(
        `[outbox] delivery failed for ${event.topic}${settled ? "" : " (and could not be recorded)"}:`,
        result.error
      )
    }
  }

  return { handled, failed, skipped }
}
