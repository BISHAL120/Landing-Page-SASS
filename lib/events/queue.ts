import { getCloudflareContext } from "@opennextjs/cloudflare"

import { createServiceClient } from "../supabase/service"
import { dispatchPendingOutbox } from "./dispatch"
import type { DispatchResult, OutboxEvent } from "./outbox"

/**
 * App-side wiring for the outbox transport.
 *
 * The binding is resolved rather than imported: in production the OpenNext
 * worker supplies it, and under plain `next dev` there is none at all. Both are
 * normal, so a missing binding is a fallback rather than an error.
 */

/** Cloudflare's producer API, as much of it as we use. */
type QueueProducer = {
  sendBatch(messages: { body: OutboxEvent }[]): Promise<void>
}

async function outboxQueue(): Promise<QueueProducer | null> {
  try {
    const { env } = await getCloudflareContext({ async: true })

    return (env as { DOMAIN_EVENTS?: QueueProducer }).DOMAIN_EVENTS ?? null
  } catch {
    // No Worker context: `next dev` without the platform proxy, a unit test, or
    // a script. The dispatcher handles the batch in-process instead.
    return null
  }
}

/**
 * Publishes what is waiting, or delivers it here when there is no queue.
 *
 * Called from the maintenance sweep, which is the backstop: a write path that
 * dispatches inline can fail without losing anything, because these rows are
 * still PENDING and this will find them.
 */
export async function deliverOutbox(limit = 20): Promise<DispatchResult> {
  const client = createServiceClient()
  const queue = await outboxQueue()

  if (!queue) {
    return dispatchPendingOutbox({ client, limit })
  }

  return dispatchPendingOutbox({
    client,
    limit,
    send: async (messages) => {
      try {
        await queue.sendBatch(messages.map((body) => ({ body })))
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  })
}

/**
 * Dispatches without holding up the response.
 *
 * For write paths that have just queued an event: the merchant's email should
 * not wait for the next sweep, but it must never delay or fail the payment that
 * produced it. The sweep is the backstop, so a failure here is only a delay.
 */
export async function dispatchOutboxInBackground(): Promise<void> {
  try {
    const { ctx } = await getCloudflareContext({ async: true })

    ctx.waitUntil(deliverOutbox())
  } catch (error) {
    console.error("[outbox] background dispatch skipped:", error)
  }
}
