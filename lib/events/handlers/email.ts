import { rpc, rpcScalar } from "../../db/query.ts"
import type {
  EventsClient,
  HandlerResult,
  OutboxEvent,
} from "../outbox.ts"

type Message = {
  subject: string
  body: string
}

function formatAmount(minor: unknown, currency: unknown): string {
  if (typeof minor !== "number") {
    return ""
  }

  const code = typeof currency === "string" && currency ? currency : "BDT"

  try {
    return new Intl.NumberFormat("en-BD", {
      style: "currency",
      currency: code,
      currencyDisplay: "narrowSymbol",
    }).format(minor / 100)
  } catch {
    return `${minor / 100} ${code}`
  }
}

function messageFor(event: OutboxEvent): Message | null {
  const store = event.store_id ? "your store" : "your workspace"

  switch (event.topic) {
    case "order.paid":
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

  if (!apiKey || !sender) {
    return { ok: false, error: "RESEND_API_KEY or EMAIL_SENDER is not set" }
  }

  try {
    const response = await fetch("https://api.resend.com/emails", {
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
      signal: AbortSignal.timeout(15_000),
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

export async function handleEmailEvent(
  client: EventsClient,
  event: OutboxEvent
): Promise<HandlerResult> {
  if (event.topic === "order.paid" && typeof event.payload.orderId === "string") {
    let withheld = false

    try {
      const value = await rpcScalar<boolean>(client, "is_order_withheld", [
        event.payload.orderId,
      ])
      withheld = value === true
    } catch {
      withheld = false
    }

    event.payload = { ...event.payload, withheld }
  }

  const message = messageFor(event)

  if (!message) {
    console.warn(`[outbox] no message for topic ${event.topic}`)
    return { ok: true }
  }

  let recipients: { email: string | null }[] = []
  let recipientError: string | null = null

  try {
    recipients = await rpc<{ email: string | null }>(
      client,
      "workspace_notification_recipients",
      [event.workspace_id]
    )
  } catch (error) {
    recipientError = error instanceof Error ? error.message : String(error)
  }

  const addresses = recipients
    .map((row) => row.email)
    .filter((email): email is string => typeof email === "string" && email.includes("@"))

  if (recipientError || addresses.length === 0) {
    return {
      ok: false,
      error: recipientError ?? "No recipients in this workspace",
    }
  }

  return sendEmail(addresses, message)
}
