import type { QueryClient } from "../db/query"

export const OUTBOX_TOPICS = {
  orderPaid: "order.paid",
  orderRefunded: "order.refunded",
  subscriptionPaid: "subscription.paid",
  orderPaidAfterClose: "order.paid_after_close",
} as const

export type OutboxTopic = (typeof OUTBOX_TOPICS)[keyof typeof OUTBOX_TOPICS]

export type OutboxEvent = {
  id: string
  workspace_id: string
  store_id: string | null
  topic: string
  payload: Record<string, unknown>
  attempts: number
}

export type HandlerResult = { ok: true } | { ok: false; error: string }

export type EventsClient = QueryClient

export type OutboxSend = (
  messages: OutboxEvent[]
) => Promise<{ ok: true } | { ok: false; error: string }>

export type DispatchResult = {
  claimed: number
  inline: boolean
}

export type ConsumeResult = {
  handled: number
  failed: number
  skipped: number
}

export function isOutboxEvent(body: unknown): body is OutboxEvent {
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
