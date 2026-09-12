"use server"

import { revalidatePath } from "next/cache"

import { requireUser } from "@/lib/auth/session"
import { getPaymentProvider } from "@/lib/payments/registry"
import { hasPermission } from "@/lib/permissions"
import { createClient } from "@/lib/supabase/server"
import { createServiceClient } from "@/lib/supabase/service"
import { getMembership } from "@/lib/tenancy/router"

import type { OrderStatus } from "./queries"

/**
 * Commerce writes from the dashboard.
 *
 * A thin wrapper over `update_order_fulfillment`, which does the real work. Two
 * checks happen here anyway, and neither is redundant:
 *
 * - The permission check gives a message the merchant can act on. The function
 *   raises `42501` for the same case, so the rule is the same one; this only
 *   decides whether the merchant reads "you do not have permission" or a generic
 *   failure.
 * - The status is narrowed to the fulfilment subset at the type level, so a
 *   caller here cannot even express a transition to PAID. `update_order_fulfillment`
 *   enforces the same thing with an error, because a type is not a boundary.
 */

export type CommerceActionResult = { ok: true } | { ok: false; error: string }

/** The only transitions a merchant may make from the dashboard. */
export type FulfillmentStatus = Extract<OrderStatus, "PROCESSING" | "COMPLETED">

export async function updateOrderFulfillment(
  workspaceId: string,
  orderId: string,
  nextStatus: FulfillmentStatus,
  note?: string
): Promise<CommerceActionResult> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "order.manage")) {
    return {
      ok: false,
      error: "You do not have permission to update orders.",
    }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("update_order_fulfillment", {
    target_order_id: orderId,
    next_status: nextStatus,
    // Omitted rather than sent as an empty string, so the history row has no
    // reason when the merchant did not give one.
    merchant_note: note?.trim() ? note.trim() : undefined,
  })

  if (error) {
    if (error.code === "P0019") {
      return {
        ok: false,
        error:
          "That change is not allowed from the order's current state. Reload to see where it is now.",
      }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You do not have permission to update this order." }
    }

    return { ok: false, error: "Could not update the order. Try again." }
  }

  // The dashboard subtree, because the order's workspace slug is not something
  // this action was given - and passing one from the client would be a value the
  // caller could choose.
  revalidatePath("/dashboard")

  return { ok: true }
}

/**
 * Refunds an order in full.
 *
 * Two phases, like a payment, and for the same reason: the intent is recorded
 * before the provider is called, so a crash mid-call leaves a refund a merchant
 * can see rather than one nobody knows about.
 *
 * Runs as the service role because half of it cannot run as a merchant -
 * `settle_order_refund` is service-role only, and the provider's settlement id
 * lives in `payment_events`, which is closed to everyone below it. The
 * authorization is therefore explicit above and again inside
 * `request_order_refund`, which checks membership for a signed-in caller.
 *
 * Refuses rather than half-refunds when the provider cannot refund: a partial
 * refund needs an order status the enum does not have, so the amount is always
 * the order's own.
 */
export async function refundOrder(
  workspaceId: string,
  orderId: string,
  reason: string
): Promise<CommerceActionResult> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "order.manage")) {
    return { ok: false, error: "You do not have permission to refund orders." }
  }

  if (reason.trim().length === 0) {
    return { ok: false, error: "A refund needs a reason." }
  }

  const service = createServiceClient()

  // Records the refund and moves the order to REFUND_PENDING in one transaction.
  const { data: refund, error: requestError } = await service.rpc(
    "request_order_refund",
    {
      target_order_id: orderId,
      refund_reason: reason.trim(),
      requested_by: user.id,
    }
  )

  if (requestError || !refund) {
    const code = requestError?.code

    if (code === "P0020" || code === "P0021") {
      return { ok: false, error: "There is no payment on this order to refund." }
    }

    if (code === "P0022") {
      return {
        ok: false,
        error:
          "This order is not in a state that can be refunded. Reload to see where it is.",
      }
    }

    if (code === "P0023") {
      return {
        ok: false,
        error:
          "The provider did not record a settlement id for this payment, so it cannot be refunded from here. Contact support.",
      }
    }

    if (code === "42501") {
      return { ok: false, error: "You do not have permission to refund this order." }
    }

    if (code === "23505") {
      return { ok: false, error: "This order already has a refund in progress." }
    }

    console.error("[refunds] could not record the refund:", requestError?.message)
    return { ok: false, error: "Could not start the refund. Try again." }
  }

  const provider = getPaymentProvider(refund.provider_key)

  if (!provider?.createRefund) {
    await service.rpc("settle_order_refund", {
      target_refund_id: refund.id,
      reported_refund_id: undefined,
      reported_outcome: "FAILED",
      reported_error: `No refund support for provider ${refund.provider_key}`,
    })

    return {
      ok: false,
      error: "Refunds are not available for the payment method used on this order.",
    }
  }

  try {
    const result = await provider.createRefund({
      providerReference: refund.provider_reference ?? "",
      providerTransactionId: refund.provider_transaction_id,
      amountMinor: refund.amount_minor,
      currency: refund.currency,
      refundReference: refund.refund_reference,
      reason: refund.reason,
    })

    await service.rpc("settle_order_refund", {
      target_refund_id: refund.id,
      reported_refund_id: result.providerRefundId ?? undefined,
      reported_outcome: result.outcome,
      reported_error: undefined,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)

    // Recorded against the refund, and the order goes back to the status it had
    // before - a provider refusing is not a refund the merchant has to chase.
    await service.rpc("settle_order_refund", {
      target_refund_id: refund.id,
      reported_refund_id: undefined,
      reported_outcome: "FAILED",
      reported_error: detail.slice(0, 500),
    })

    console.error("[refunds] provider refused:", detail)

    return { ok: false, error: "The payment provider refused the refund." }
  }

  revalidatePath("/dashboard")

  return { ok: true }
}

/**
 * Saves the merchant's own notes against a customer.
 *
 * Written with the caller's own client, not the service role: the RLS policy on
 * `customers` already restricts updates to an ADMIN of the workspace, and this is
 * exactly the kind of write that should go through the policy rather than around
 * it. The role check above is for the message, not for the boundary.
 *
 * The catalogue has no `customer.manage` - requirement 10.3 defines customers as
 * read-only for staff - so the threshold is named for what it is: not STAFF.
 */
export async function updateCustomerNotes(
  workspaceId: string,
  customerId: string,
  notes: string
): Promise<CommerceActionResult> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (membership.role === "STAFF") {
    return { ok: false, error: "Your role can see customers but not edit them." }
  }

  const trimmed = notes.trim()

  if (trimmed.length > 4000) {
    return { ok: false, error: "Those notes are too long." }
  }

  const supabase = await createClient()

  const { data, error } = await supabase
    .from("customers")
    .update({ notes: trimmed === "" ? null : trimmed })
    .eq("workspace_id", workspaceId)
    .eq("id", customerId)
    .select("id")

  if (error) {
    return { ok: false, error: "Could not save the notes. Try again." }
  }

  // No rows means the policy refused it - the role changed, or the customer is
  // not in this workspace.
  if (!data || data.length === 0) {
    return { ok: false, error: "You do not have permission to edit this customer." }
  }

  revalidatePath("/dashboard")

  return { ok: true }
}
