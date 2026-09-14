import { createClient } from "@supabase/supabase-js"

import { deliverPendingConversionsWith } from "../../../lib/conversions/deliver"
import { consumeMessages } from "../../../lib/events/consume"
import type { OutboxEvent } from "../../../lib/events/outbox"
import type { Database } from "../../../lib/supabase/types"

/**
 * The outbox queue consumer.
 *
 * A Worker of its own rather than a handler on the app. `@opennextjs/cloudflare`
 * generates the app's worker entry and overwrites it on every build, and it
 * exports no `queue()` — so there is nowhere for this to live in that bundle.
 * Keeping it separate also means a slow delivery cannot occupy the worker that
 * serves storefronts.
 *
 * It does not decide retries. The database owns them: `claim_outbox_events` took
 * a lease on every message in the batch, and `consumeMessages` settles each row
 * through `settle_outbox_event`, which applies the backoff and dead-letters at
 * the attempt ceiling. So this deliberately never throws — a thrown error would
 * make the queue redeliver work whose outcome was already recorded, and a
 * merchant would be emailed twice for one sale.
 */

type Env = {
  NEXT_PUBLIC_SUPABASE_URL: string
  SUPABASE_SERVICE_ROLE_KEY: string
}

/** The parts of the queue message API this handler uses. */
type QueueMessage<T> = {
  id: string
  body: T
  attempts: number
  ack(): void
  retry(): void
}

type MessageBatch<T> = {
  queue: string
  messages: QueueMessage<T>[]
}

/**
 * Narrows a message body to an outbox event.
 *
 * A message that arrived before a producer was redeployed, or a hand-sent test
 * message, should be dropped rather than crash the batch.
 */
function isOutboxEvent(body: unknown): body is OutboxEvent {
  if (typeof body !== "object" || body === null) {
    return false
  }

  const candidate = body as Partial<OutboxEvent>

  return (
    typeof candidate.id === "string" &&
    typeof candidate.topic === "string" &&
    typeof candidate.workspace_id === "string" &&
    candidate.payload !== null &&
    typeof candidate.payload === "object"
  )
}

const consumer = {
  async queue(batch: MessageBatch<OutboxEvent>, env: Env): Promise<void> {
    const events = batch.messages
      .map((message) => message.body)
      .filter(isOutboxEvent)

    const invalid = batch.messages.length - events.length

    if (invalid > 0) {
      console.warn(
        `[consumer] dropped ${invalid} message(s) that are not outbox events`
      )
    }

    if (events.length === 0) {
      return
    }

    const client = createClient<Database>(
      env.NEXT_PUBLIC_SUPABASE_URL,
      env.SUPABASE_SERVICE_ROLE_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } }
    )

    const result = await consumeMessages(client, events)

    console.log(
      `[consumer] queue=${batch.queue} handled=${result.handled} ` +
        `failed=${result.failed} skipped=${result.skipped}`
    )

    // A verified payment queues a Purchase conversion in the same transaction
    // that records the payment. Draining here is what makes it go out
    // promptly rather than at the next maintenance sweep - the sweep is the
    // backstop. Never throws, so a slow ad provider cannot fail the batch and
    // cause the merchants' notifications to be redelivered.
    const conversions = await deliverPendingConversionsWith(client)

    if (conversions.claimed > 0) {
      console.log(
        `[consumer] conversions claimed=${conversions.claimed} ` +
          `delivered=${conversions.delivered} failed=${conversions.failed}`
      )
    }
  },
}

export default consumer

