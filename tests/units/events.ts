/**
 * The outbox consumer's contract.
 *
 * Mocked - no Postgres, no network. `consumeMessages` is the code the queue
 * carries, and a queue is the one place a mistake is silent: a handler that
 * throws gets redelivered, a row that is never settled comes back on its lease,
 * and both look like nothing at all from the outside.
 *
 * The fake query client records what was settled rather than performing it, so
 * the assertions are about routing and outcome, not about the database driver.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import type { QueryClient } from "../../lib/db/query.ts"
import { consumeMessages } from "../../lib/events/consume.ts"
import type { OutboxEvent } from "../../lib/events/outbox.ts"

const { check, finish } = createChecker()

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

  const client: QueryClient = {
    async query(text, params = []) {
      if (text.includes("FROM workspace_notification_recipients")) {
        if (options.recipientError) {
          throw new Error(options.recipientError)
        }
        return { rows: options.recipients ?? [] }
      }

      if (text.includes("FROM settle_outbox_event")) {
        settled.push({
          id: params[0] as string,
          delivered: params[1] as boolean,
          error: (params[2] as string | null | undefined) ?? undefined,
        })
        return { rows: [] }
      }

      if (text.includes("FROM is_order_withheld")) {
        return { rows: [{ withheld: false }] }
      }

      return { rows: [] }
    },
  }

  return { client, settled }
}

function event(overrides: Partial<OutboxEvent> = {}): OutboxEvent {
  return {
    id: `event-${Math.random().toString(36).slice(2, 10)}`,
    workspace_id: "workspace-1",
    store_id: "store-1",
    topic: "order.paid",
    payload: { orderId: "order-1", amountMinor: 2500, currency: "BDT" },
    attempts: 1,
    ...overrides,
  }
}

async function main() {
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

  const noRecipients = stubClient({ recipients: [] })
  const noRecipientsResult = await consumeMessages(noRecipients.client, [event()])

  check(
    "an event with no recipients is settled as failed with the reason",
    noRecipientsResult.failed === 1 &&
      noRecipients.settled[0]?.delivered === false &&
      noRecipients.settled[0]?.error === "No recipients in this workspace",
    { result: noRecipientsResult, settled: noRecipients.settled }
  )

  const providerDown = stubClient({
    recipients: [{ email: "owner@example.com", full_name: "Owner" }],
  })

  const providerDownResult = await consumeMessages(providerDown.client, [
    event({
      payload: { orderId: "order-2", amountMinor: 1000, currency: "BDT" },
    }),
  ])

  check(
    "a missing email provider is recorded as a failed delivery, not thrown",
    providerDownResult.failed === 1 &&
      providerDown.settled[0]?.delivered === false &&
      providerDown.settled[0]?.error?.includes("RESEND_API_KEY") === true,
    { result: providerDownResult, settled: providerDown.settled }
  )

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
