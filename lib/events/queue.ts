import { getCloudflareContext } from "@opennextjs/cloudflare"

import { withServiceTransaction } from "../db/tenant"
import { dispatchPendingOutbox } from "./dispatch"
import type { DispatchResult, OutboxEvent } from "./outbox"

type QueueProducer = {
  sendBatch(messages: { body: OutboxEvent }[]): Promise<void>
}

/**
 * Whether this process has an OpenNext Worker context at all.
 *
 * The VPS/Node deployment has none; asking `getCloudflareContext` there would
 * try to start Wrangler. Without a context the dispatcher consumes the outbox
 * inline instead of publishing to a Cloudflare Queue.
 */
function hasCloudflareContext(): boolean {
  return Symbol.for("__cloudflare-context__") in globalThis
}

async function outboxQueue(): Promise<QueueProducer | null> {
  if (!hasCloudflareContext()) {
    return null
  }

  try {
    const { env } = await getCloudflareContext({ async: true })

    return (env as { DOMAIN_EVENTS?: QueueProducer }).DOMAIN_EVENTS ?? null
  } catch {
    return null
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function deliverOutbox(limit = 20): Promise<DispatchResult> {
  const queue = await outboxQueue()

  try {
    return await withServiceTransaction((client) =>
      dispatchPendingOutbox({
        client,
        limit,
        ...(queue
          ? {
              send: async (messages: OutboxEvent[]) => {
                try {
                  await queue.sendBatch(messages.map((body) => ({ body })))
                  return { ok: true as const }
                } catch (error) {
                  return { ok: false as const, error: messageOf(error) }
                }
              },
            }
          : {}),
      })
    )
  } catch (error) {
    console.error("[outbox] dispatch skipped:", messageOf(error))
    return { claimed: 0, inline: false }
  }
}

export async function dispatchOutboxInBackground(): Promise<void> {
  if (!hasCloudflareContext()) {
    // Node/VPS: no `waitUntil`, so dispatch in-process without blocking the
    // webhook response. The maintenance sweep is still the backstop.
    void deliverOutbox().catch((error) => {
      console.error("[outbox] background dispatch failed:", messageOf(error))
    })
    return
  }

  try {
    const { ctx } = await getCloudflareContext({ async: true })

    ctx.waitUntil(deliverOutbox())
  } catch (error) {
    console.error("[outbox] background dispatch skipped:", error)
  }
}
