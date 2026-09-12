"use server"

import { revalidatePath } from "next/cache"

import { requireUser } from "@/lib/auth/session"
import { hasPermission } from "@/lib/permissions"
import { createClient } from "@/lib/supabase/server"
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
