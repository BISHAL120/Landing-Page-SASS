/**
 * The outbox contract shared by the app and the queue consumer.
 *
 * `workers/events-consumer` imports this file directly, so nothing here may
 * import Next.js, and everything here imports its neighbours by relative path
 * rather than through the `@/` alias — the worker's bundle resolves relative
 * paths without needing the app's tsconfig.
 */

import type { SupabaseClient } from "@supabase/supabase-js"

import type { Database } from "../supabase/types"

/**
 * Topics that carry an email to the workspace's owners and admins.
 *
 * These are the topics the outbox has written since the first payment. The
 * queue is transport, not the queue of record: `tenant_outbox_events` still
 * owns attempts, backoff and dead-lettering, so a topic missing from every
 * table below is a deployment that is ahead of its consumer.
 */
export const OUTBOX_TOPICS = {
  orderPaid: "order.paid",
  orderRefunded: "order.refunded",
  subscriptionPaid: "subscription.paid",
  orderPaidAfterClose: "order.paid_after_close",
} as const

export type OutboxTopic = (typeof OUTBOX_TOPICS)[keyof typeof OUTBOX_TOPICS]

/** One row of `tenant_outbox_events`, as `claim_outbox_events` returns it. */
export type OutboxEvent = {
  id: string
  workspace_id: string
  store_id: string | null
  topic: string
  payload: Record<string, unknown>
  attempts: number
}

/**
 * The outcome of handling one event.
 *
 * `{ ok: true }` covers "delivered" and "there was nothing to say" alike: both
 * mean the row is finished, and the second is deliberately not an error because
 * retrying it would never produce a different answer.
 */
export type HandlerResult = { ok: true } | { ok: false; error: string }

/** A service-role client. RLS is bypassed, so this is server code only. */
export type EventsClient = SupabaseClient<Database>

/**
 * Publishes a claimed batch.
 *
 * Deliberately structural rather than Cloudflare's `Queue` type: the app's
 * tsconfig has no Workers globals, and pulling them in for one method would
 * change the types of the whole build.
 */
export type OutboxSend = (
  messages: OutboxEvent[]
) => Promise<{ ok: true } | { ok: false; error: string }>

export type DispatchResult = {
  /** Rows taken off the outbox this pass. */
  claimed: number
  /** True when the batch was handled in this process (no queue binding). */
  inline: boolean
}

export type ConsumeResult = {
  handled: number
  failed: number
  /** Events with no handler, finished without being delivered. */
  skipped: number
}
