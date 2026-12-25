"use server"

import { revalidatePath } from "next/cache"

import { requireUser } from "@/lib/auth/session"
import { databaseError } from "@/lib/db/errors"
import { withServiceTransaction, withTenantTransaction } from "@/lib/db/tenant"
import { getPaymentProvider } from "@/lib/payments/registry"
import { hasPermission } from "@/lib/permissions"
import { getMembership } from "@/lib/tenancy/router"

import {
  requestOrderRefundFromDb,
  settleOrderRefundFromDb,
  updateCustomerNotesFromDb,
  updateOrderFulfillmentFromDb,
  verifyCodAdvanceFromDb,
  type RefundRequestResult,
  type UpdateFulfillmentResult,
  type VerifyCodAdvanceResult,
} from "./repository"
import type { OrderStatus } from "./types"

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

  let result: UpdateFulfillmentResult

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) =>
        updateOrderFulfillmentFromDb(
          client,
          workspaceId,
          orderId,
          nextStatus,
          note?.trim() ? note.trim() : null
        )
    )
  } catch {
    return { ok: false, error: "Could not update the order. Try again." }
  }

  if (!result.ok) {
    if (result.code === "P0019") {
      return {
        ok: false,
        error:
          "That change is not allowed from the order's current state. Reload to see where it is now.",
      }
    }

    if (result.code === "42501") {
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
 * Verifies a customer's COD advance in the merchant's workspace.
 *
 * RBAC is the same `order.manage` check as fulfilment, and the database RPC
 * repeats it with ADMIN/OWNER membership. The workspace-scoped lookup in
 * `verifyCodAdvanceFromDb` ensures an order from another tenant is never
 * touched; the RPC writes the verification timestamp/user and an audit history
 * entry, and only then reduces the amount due.
 */
export async function verifyCodAdvance(
  workspaceId: string,
  orderId: string
): Promise<CommerceActionResult> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "order.manage")) {
    return {
      ok: false,
      error: "You do not have permission to verify advances.",
    }
  }

  let result: VerifyCodAdvanceResult

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => verifyCodAdvanceFromDb(client, workspaceId, orderId)
    )
  } catch {
    return { ok: false, error: "Could not verify the advance. Try again." }
  }

  if (!result.ok) {
    if (result.code === "P0019") {
      return {
        ok: false,
        error:
          "There is no pending advance to verify on this order. Reload to see its current state.",
      }
    }

    if (result.code === "42501") {
      return {
        ok: false,
        error: "You do not have permission to verify this advance.",
      }
    }

    return { ok: false, error: "Could not verify the advance. Try again." }
  }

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
 * Runs as the service actor because half of it cannot run as a merchant -
 * `settle_order_refund` is service-role only, and the provider's settlement id
 * lives in `payment_events`, which is closed to everyone below it. The
 * authorization is therefore explicit above and again inside
 * `request_order_refund`, which checks membership for a signed-in caller (the
 * user id travels with the service transaction).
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

  // Records the refund and moves the order to REFUND_PENDING in one transaction.
  let request: RefundRequestResult

  try {
    request = await withServiceTransaction(
      (client) =>
        requestOrderRefundFromDb(
          client,
          workspaceId,
          orderId,
          reason.trim(),
          user.id
        ),
      { userId: user.id, workspaceId }
    )
  } catch (error) {
    console.error(
      "[refunds] could not record the refund:",
      databaseError(error).message
    )
    return { ok: false, error: "Could not start the refund. Try again." }
  }

  if (!request.ok) {
    const code = request.code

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

    console.error("[refunds] could not record the refund:", request.message)
    return { ok: false, error: "Could not start the refund. Try again." }
  }

  const refund = request.refund
  const settle = async (input: {
    reportedRefundId?: string | null
    outcome: "REFUNDED" | "PROCESSING" | "FAILED"
    reportedError?: string | null
  }) => {
    try {
      await withServiceTransaction(
        (client) => settleOrderRefundFromDb(client, refund.id, input),
        { workspaceId }
      )
    } catch {
      // Original behavior ignored settlement-record failures; the provider
      // result has already been applied or refused.
    }
  }

  const provider = getPaymentProvider(refund.provider_key)

  if (!provider?.createRefund) {
    await settle({
      outcome: "FAILED",
      reportedError: `No refund support for provider ${refund.provider_key}`,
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

    await settle({
      reportedRefundId: result.providerRefundId,
      outcome: result.outcome,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)

    // Recorded against the refund, and the order goes back to the status it had
    // before - a provider refusing is not a refund the merchant has to chase.
    await settle({
      outcome: "FAILED",
      reportedError: detail.slice(0, 500),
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
 * Written with a user-actor transaction, not the service actor: the RLS policy
 * on `customers` already restricts updates to an ADMIN of the workspace, and
 * this is exactly the kind of write that should go through the policy rather
 * than around it. The role check above is for the message, not for the boundary.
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

  let result

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) =>
        updateCustomerNotesFromDb(
          client,
          workspaceId,
          customerId,
          trimmed === "" ? null : trimmed
        )
    )
  } catch {
    return { ok: false, error: "Could not save the notes. Try again." }
  }

  if (!result.ok) {
    return {
      ok: false,
      error:
        result.reason === "not_found"
          ? "You do not have permission to edit this customer."
          : "Could not save the notes. Try again.",
    }
  }

  revalidatePath("/dashboard")

  return { ok: true }
}
