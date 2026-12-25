import { isOutboxEvent, type OutboxEvent } from "../../../lib/events/outbox"

/**
 * The outbox queue consumer.
 *
 * Cloudflare Workers cannot open the TCP sockets the Node pg driver needs for
 * Neon, so this Worker does not hold a database client. It forwards each
 * claimed batch to the app's secret-gated internal endpoint, which runs the
 * outbox settlement and conversion delivery on the VPS app process through the
 * shared pg pool. That keeps the worker free of Supabase and Neon credentials:
 * it only needs the app origin and the internal shared secret.
 */

type Env = {
  BIKRY_APP_URL: string
  MAINTENANCE_SECRET: string
}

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

    const origin = env.BIKRY_APP_URL?.trim().replace(/\/+$/, "")
    const secret = env.MAINTENANCE_SECRET?.trim()

    if (!origin || !secret) {
      console.warn(
        "[consumer] BIKRY_APP_URL or MAINTENANCE_SECRET is not configured; dropping batch"
      )
      return
    }

    try {
      const response = await fetch(`${origin}/api/v1/internal/events-consumer`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(20_000),
      })

      if (!response.ok) {
        console.warn(
          `[consumer] internal endpoint answered ${response.status}; rows keep their lease and are reclaimable`
        )
        return
      }

      const body = (await response.json().catch(() => null)) as {
        handled?: number
        failed?: number
        skipped?: number
        conversions?: { claimed?: number; delivered?: number; failed?: number }
      } | null

      console.log(
        `[consumer] queue=${batch.queue} handled=${body?.handled ?? 0} ` +
          `failed=${body?.failed ?? 0} skipped=${body?.skipped ?? 0}` +
          (body?.conversions?.claimed
            ? ` conversions claimed=${body.conversions.claimed} delivered=${body.conversions.delivered} failed=${body.conversions.failed}`
            : "")
      )
    } catch (error) {
      console.warn(
        `[consumer] could not reach the app: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  },
}

export default consumer
