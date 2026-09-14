/**
 * The outbox consumer's contract.
 *
 * Pure - no database, no network. `consumeMessages` is the code the queue
 * carries, and a queue is the one place a mistake is silent: a handler that
 * throws gets redelivered, a row that is never settled comes back on its lease,
 * and both look like nothing at all from the outside.
 *
 * The stub client records what was settled rather than performing it, so the
 * assertions are about the routing and the outcome, not about Supabase.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import { consumeMessages } from "../../lib/events/consume.ts"
import type { EventsClient, OutboxEvent } from "../../lib/events/outbox.ts"

const { check, finish } = createChecker()

// The email handler reads these. Cleared so the suite cannot reach Resend even
// if the developer's environment has a key - a test that can send mail is a test
// that will.
delete process.env.RESEND_API_KEY
delete process.env.EMAIL_SENDER

type Settled = { id: string; delivered: boolean; error: string | undefined }

function stubClient(
  options: {
    recipients?: { email: string; full_name: string }[]
    recipientError?: string
  } = {}
) {
  const settled: Settled[] = []

  const client = {
    rpc(name: string, args: Record<string, unknown>) {
      if (name === "workspace_notification_recipients") {
        return Promise.resolve({
          data: options.recipients ?? [],
          error: options.recipientError ? { message: options.recipientError } : null,
        })
      }

      if (name === "settle_outbox_event") {
        settled.push({
          id: args.p_event_id as string,
          delivered: args.p_delivered as boolean,
          error: args.p_error as string | undefined,
        })

        return Promise.resolve({ data: null, error: null })
      }

      if (name === "is_order_withheld") {
        return Promise.resolve({ data: false, error: null })
      }

      return Promise.resolve({ data: null, error: null })
    },
  } as unknown as EventsClient

  return { client, settled }
}

function event(overrides: Partial<OutboxEvent> = {}): OutboxEvent {
  return {
    id: `event-${Math.random().toString(36).slice(2, 10)}`,
    workspace_id: "workspace-1",
    store_id: "store-1",
    topic: "order.paid",
    payload: { orderId: "order-1", amountMinor: 2500, currency: "USD" },
    attempts: 1,
    ...overrides,
  }
}

async function main() {
  // A topic nobody has written copy for is finished, not failed: retrying it
  // would never produce a different answer.
  const unknown = stubClient()
  const unknownResult = await consumeMessages(unknown.client, [
    event({ topic: "something.new" }),
  ])

  check(
    "an unknown topic is skipped and settled as delivered",
    unknownResult.skipped === 1 &&
      unknownResult.failed === 0 &&
      unknown.settled[0]?.delivered === true,
    { result: unknownResult, settled: unknown.settled }
  )

  // No recipients is a failed delivery, not an exception - the row goes back
  // with its backoff rather than killing the batch.
  const noRecipients = stubClient({ recipients: [] })
  const noRecipientsResult = await consumeMessages(noRecipients.client, [event()])

  check(
    "an event with no recipients is settled as failed with the reason",
    noRecipientsResult.failed === 1 &&
      noRecipients.settled[0]?.delivered === false &&
      noRecipients.settled[0]?.error === "No recipients in this workspace",
    { result: noRecipientsResult, settled: noRecipients.settled }
  )

  // A provider failure is recorded against the event. This is the case the
  // queue must never turn into a redelivery: the outcome is known, so a retry
  // would email somebody twice.
  const providerDown = stubClient({
    recipients: [{ email: "owner@example.com", full_name: "Owner" }],
  })

  const providerDownResult = await consumeMessages(providerDown.client, [
    event({
      payload: { orderId: "order-2", amountMinor: 1000, currency: "USD" },
    }),
  ])

  check(
    "a missing email provider is recorded as a failed delivery, not thrown",
    providerDownResult.failed === 1 &&
      providerDown.settled[0]?.delivered === false &&
      providerDown.settled[0]?.error?.includes("RESEND_API_KEY") === true,
    { result: providerDownResult, settled: providerDown.settled }
  )

  // A batch is processed event by event, so one bad row cannot stop the others.
  const mixed = stubClient({
    recipients: [{ email: "owner@example.com", full_name: "Owner" }],
  })

  const mixedResult = await consumeMessages(mixed.client, [
    event({ topic: "unknown.topic" }),
    event({ topic: "order.paid" }),
    event({ topic: "order.refunded" }),
  ])

  check(
    "every event in a batch is settled",
    mixed.settled.length === 3 &&
      mixedResult.skipped === 1 &&
      mixedResult.failed === 2,
    { result: mixedResult, settled: mixed.settled }
  )

  finish("events")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
