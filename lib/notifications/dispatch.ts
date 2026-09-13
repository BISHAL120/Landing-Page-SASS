import { createServiceClient } from "@/lib/supabase/service"

/**
 * The outbox consumer.
 *
 * Everything that happens after a payment is committed is written to
 * `tenant_outbox_events` inside the same transaction and delivered from here -
 * which is what keeps a slow email provider from ever delaying or rolling back a
 * payment. Requirement 16.4 asks for exactly that split, and this is the other
 * half of it.
 *
 * Draining is idempotent by construction: `claim_outbox_events` takes rows with
 * `for update skip locked` and leases them, so two concurrent drains cannot both
 * send the same message, and a drain that dies mid-send leaves rows that come
 * back when their lease expires.
 *
 * Nothing here throws. A delivery failure is recorded against the event and
 * retried with backoff; after a few attempts it becomes a dead letter for an
 * operator, because an email that cannot be delivered is not a reason for the
 * whole sweep to fail.
 */

const RESEND_ENDPOINT = "https://api.resend.com/emails"
const REQUEST_TIMEOUT_MS = 15_000

type OutboxEvent = {
  id: string
  workspace_id: string
  store_id: string | null
  topic: string
  payload: Record<string, unknown>
  attempts: number
}

type Message = {
  subject: string
  body: string
}

/** Minor units to a readable amount, for the message body. */
function formatAmount(minor: unknown, currency: unknown): string {
  if (typeof minor !== "number") {
    return ""
  }

  const code = typeof currency === "string" && currency ? currency : "USD"

  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
    }).format(minor / 100)
  } catch {
    // An unrecognised currency code is not worth failing a notification over.
    return `${minor / 100} ${code}`
  }
}

/**
 * What to say for a topic.
 *
 * An unknown topic returns null rather than a generic message: a row nobody has
 * written copy for is a deployment that is ahead of its consumer, and delivering
 * "something happened" helps nobody. It is marked delivered so it stops being
 * retried, and the gap is the missing case in this switch.
 */
function messageFor(event: OutboxEvent): Message | null {
  const store = event.store_id ? "your store" : "your workspace"

  switch (event.topic) {
    case "order.paid":
      // A withheld order's amount is the detail the plan limit holds back, so
      // the email announces the sale without it. Telling a merchant "$25" and
      // then refusing to say what it was for would be worse than either.
      if (event.payload.withheld === true) {
        return {
          subject: "A new order came in — past your plan's limit",
          body:
            `A shopper completed an order on ${store}, and it is past the monthly ` +
            `limit of your current plan.\n\n` +
            `The sale went through and the shopper has been taken care of. Its ` +
            `details are held until you move to a higher plan — which reveals it ` +
            `immediately, along with anything else already placed this month.`,
        }
      }

      return {
        subject: `New order — ${formatAmount(event.payload.amountMinor, event.payload.currency)}`,
        body:
          `An order was paid on ${store}.\n\n` +
          `Amount: ${formatAmount(event.payload.amountMinor, event.payload.currency)}\n` +
          `Order: ${String(event.payload.orderId ?? "")}\n\n` +
          `Open your dashboard for the customer's details and to mark it fulfilled.`,
      }

    case "order.refunded":
      return {
        subject: `Refund sent — ${formatAmount(event.payload.amountMinor, event.payload.currency)}`,
        body:
          `A refund has been completed on ${store}.\n\n` +
          `Amount: ${formatAmount(event.payload.amountMinor, event.payload.currency)}\n` +
          `Order: ${String(event.payload.orderId ?? "")}`,
      }

    case "subscription.paid":
      return {
        subject: "Payment received — your plan is active",
        body:
          `We recorded a payment of ${formatAmount(event.payload.amountMinor, event.payload.currency)} ` +
          `for ${String(event.payload.invoiceNumber ?? "your invoice")}.\n\n` +
          (event.payload.periodEnd
            ? `Your plan is active until ${String(event.payload.periodEnd).slice(0, 10)}.\n\n`
            : "") +
          `Recorded by: ${String(event.payload.source ?? "the platform")}.`,
      }

    case "order.paid_after_close":
      // The one outcome a merchant cannot see in their own dashboard: money
      // taken for an order that will not be fulfilled. Worth an email of its own
      // rather than a line in a summary.
      return {
        subject: "Action needed: payment received for a closed order",
        body:
          `${formatAmount(event.payload.amountMinor, event.payload.currency)} was paid for an order that is no longer open ` +
          `(${String(event.payload.orderStatus ?? "closed")}), so it will not be fulfilled.\n\n` +
          `Order: ${String(event.payload.orderId ?? "")}\n` +
          `Provider: ${String(event.payload.providerKey ?? "")}\n\n` +
          `A refund is likely owed.`,
      }

    default:
      return null
  }
}

async function sendEmail(
  to: string[],
  message: Message
): Promise<{ ok: true } | { ok: false; error: string }> {
  const apiKey = process.env.RESEND_API_KEY
  const sender = process.env.EMAIL_SENDER
  const senderName = process.env.EMAIL_SENDER_NAME ?? "Bikry"

  // Nothing to send with. Reported as a failure rather than swallowed, so the
  // event stays pending and an operator sees the queue growing instead of
  // finding out from a merchant who was never told.
  if (!apiKey || !sender) {
    return { ok: false, error: "RESEND_API_KEY or EMAIL_SENDER is not set" }
  }

  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${senderName} <${sender}>`,
        to,
        subject: message.subject,
        text: message.body,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!response.ok) {
      const detail = await response.text()

      return { ok: false, error: `Resend ${response.status}: ${detail.slice(0, 200)}` }
    }

    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export type DrainResult = {
  claimed: number
  delivered: number
  failed: number
  skipped: number
}

/**
 * Delivers what is waiting.
 *
 * Called from the maintenance sweep rather than from the request that caused the
 * event. A payment webhook acknowledges the provider in milliseconds and an
 * email is a second or two of somebody else's downtime.
 */
export async function drainOutbox(limit = 20): Promise<DrainResult> {
  const supabase = createServiceClient()

  const { data: claimed, error: claimError } = await supabase.rpc(
    "claim_outbox_events",
    { p_limit: limit }
  )

  if (claimError) {
    console.error("[outbox] could not claim events:", claimError.message)
    return { claimed: 0, delivered: 0, failed: 0, skipped: 0 }
  }

  const events = (claimed ?? []) as OutboxEvent[]

  let delivered = 0
  let failed = 0
  let skipped = 0

  for (const event of events) {
    // Resolved before the copy is chosen rather than inside it, because a
    // withheld order changes what the message may say.
    if (event.topic === "order.paid" && typeof event.payload.orderId === "string") {
      const { data: withheld } = await supabase.rpc("is_order_withheld", {
        target_order_id: event.payload.orderId,
      })

      event.payload = { ...event.payload, withheld: withheld === true }
    }

    const message = messageFor(event)

    if (!message) {
      // Nothing to say, so there is nothing to retry either.
      await supabase.rpc("settle_outbox_event", {
        p_event_id: event.id,
        p_delivered: true,
      })
      skipped += 1
      console.warn(`[outbox] no message for topic ${event.topic}`)
      continue
    }

    // One lookup per event rather than one per recipient: the audience is the
    // workspace's owners and admins, which does not change between events.
    const { data: recipients, error: recipientError } = await supabase.rpc(
      "workspace_notification_recipients",
      { target_workspace_id: event.workspace_id }
    )

    const addresses = (recipients ?? [])
      .map((row: { email: string }) => row.email)
      .filter((email: string) => typeof email === "string" && email.includes("@"))

    if (recipientError || addresses.length === 0) {
      await supabase.rpc("settle_outbox_event", {
        p_event_id: event.id,
        p_delivered: false,
        p_error: recipientError?.message ?? "No recipients in this workspace",
      })
      failed += 1
      continue
    }

    const result = await sendEmail(addresses, message)

    await supabase.rpc("settle_outbox_event", {
      p_event_id: event.id,
      p_delivered: result.ok,
      p_error: result.ok ? undefined : result.error,
    })

    if (result.ok) {
      delivered += 1
    } else {
      failed += 1
      console.error(`[outbox] delivery failed for ${event.topic}:`, result.error)
    }
  }

  return { claimed: events.length, delivered, failed, skipped }
}
