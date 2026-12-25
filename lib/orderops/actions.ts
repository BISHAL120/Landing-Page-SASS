"use server"

import { revalidatePath } from "next/cache"

import { databaseError } from "@/lib/db/errors"
import { withTenantTransaction } from "@/lib/db/tenant"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

import {
  addBlockedPhoneFromDb,
  bulkConfirmOrdersFromDb,
  logOrderCallFromDb,
  removeBlockedPhoneFromDb,
  setOrderConfirmationStateFromDb,
} from "./repository"
import {
  blockedPhoneInputSchema,
  bulkConfirmInputSchema,
  orderCallLogInputSchema,
  orderConfirmationInputSchema,
} from "./schema"
import type { OrderConfirmationState } from "./types"

export type OrderOpsActionResult =
  | { ok: true; confirmed?: number; message?: string }
  | { ok: false; error: string }

function confirmationError(code: string | undefined): string {
  switch (code) {
    case "P0019":
      return "That confirmation change is not allowed from the order's current state."
    case "P0016":
      return "That order could not be found."
    case "42501":
      return "You do not have permission to change order confirmations."
    case "22023":
      return "Check the note and try again."
    default:
      return "Could not update the order confirmation. Try again."
  }
}

function revalidateOrderOps(workspaceSlug: string, extra: string[] = []): void {
  revalidatePath(`/dashboard/${workspaceSlug}/call-queue`)
  revalidatePath(`/dashboard/${workspaceSlug}/orders`)
  revalidatePath(`/dashboard/${workspaceSlug}/low-stock`)

  for (const path of extra) {
    revalidatePath(path)
  }
}

export async function setOrderConfirmation(input: {
  workspaceSlug: string
  orderId: string
  state: OrderConfirmationState
  note?: string
}): Promise<OrderOpsActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "order.manage"
  )

  const parsed = orderConfirmationInputSchema.safeParse({
    state: input.state,
    note: input.note,
  })

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Check the confirmation details.",
    }
  }

  if (!/^[0-9a-f-]{36}$/i.test(input.orderId)) {
    return { ok: false, error: "That order could not be found." }
  }

  let result: Awaited<ReturnType<typeof setOrderConfirmationStateFromDb>>

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        setOrderConfirmationStateFromDb(
          client,
          input.orderId,
          parsed.data.state,
          parsed.data.note?.trim() ? parsed.data.note.trim() : null
        )
    )
  } catch (error) {
    result = { ok: false, message: databaseError(error).message }
  }

  if (!result.ok) {
    console.error("[orderops] confirmation state update failed:", result.message)
    return { ok: false, error: confirmationError(result.code) }
  }

  revalidateOrderOps(input.workspaceSlug, [
    `/dashboard/${input.workspaceSlug}/orders/${input.orderId}`,
  ])

  return { ok: true }
}

export async function logOrderCall(input: {
  workspaceSlug: string
  orderId: string
  note: string
  nextState?: OrderConfirmationState
}): Promise<OrderOpsActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "order.manage"
  )

  const parsed = orderCallLogInputSchema.safeParse({
    note: input.note,
    nextState: input.nextState,
  })

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Check the call log details.",
    }
  }

  if (!/^[0-9a-f-]{36}$/i.test(input.orderId)) {
    return { ok: false, error: "That order could not be found." }
  }

  let result: Awaited<ReturnType<typeof logOrderCallFromDb>>

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        logOrderCallFromDb(
          client,
          input.orderId,
          parsed.data.note,
          parsed.data.nextState ?? null
        )
    )
  } catch (error) {
    result = { ok: false, message: databaseError(error).message }
  }

  if (!result.ok) {
    console.error("[orderops] call attempt log failed:", result.message)
    return { ok: false, error: confirmationError(result.code) }
  }

  revalidateOrderOps(input.workspaceSlug, [
    `/dashboard/${input.workspaceSlug}/orders/${input.orderId}`,
  ])

  return { ok: true }
}

export async function bulkConfirmOrders(input: {
  workspaceSlug: string
  orderIds: string[]
  note?: string
}): Promise<OrderOpsActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "order.manage"
  )

  const parsed = bulkConfirmInputSchema.safeParse({
    orderIds: input.orderIds,
    note: input.note,
  })

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Select orders to confirm.",
    }
  }

  let result: Awaited<ReturnType<typeof bulkConfirmOrdersFromDb>>

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        bulkConfirmOrdersFromDb(
          client,
          workspace.id,
          parsed.data.orderIds,
          parsed.data.note?.trim() ? parsed.data.note.trim() : null
        )
    )
  } catch (error) {
    result = { ok: false, message: databaseError(error).message }
  }

  if (!result.ok) {
    console.error("[orderops] bulk confirm failed:", result.message)
    return { ok: false, error: confirmationError(result.code) }
  }

  revalidateOrderOps(input.workspaceSlug)

  return {
    ok: true,
    confirmed: result.confirmed,
    message: `${result.confirmed} ${result.confirmed === 1 ? "order" : "orders"} confirmed.`,
  }
}

export async function saveBlockedPhone(input: {
  workspaceSlug: string
  storeId: string
  phone: string
  reason?: string
}): Promise<OrderOpsActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "order.manage"
  )

  const parsed = blockedPhoneInputSchema.safeParse({
    phone: input.phone,
    reason: input.reason,
  })

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Check the phone number.",
    }
  }

  let result: Awaited<ReturnType<typeof addBlockedPhoneFromDb>>

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        addBlockedPhoneFromDb(client, {
          workspaceId: workspace.id,
          storeId: input.storeId,
          phone: parsed.data.phone,
          reason: parsed.data.reason?.trim() ? parsed.data.reason.trim() : null,
          createdBy: user.id,
        })
    )
  } catch (error) {
    result = { ok: false, message: databaseError(error).message }
  }

  if (!result.ok) {
    if (result.code === "23505") {
      return { ok: false, error: "That phone number is already blocked for this store." }
    }

    if (result.code === "42501") {
      return { ok: false, error: "You do not have permission to block phones for this store." }
    }

    if (result.code === "23514" || result.code === "22023") {
      return { ok: false, error: "Check the phone number and reason." }
    }

    console.error("[orderops] block phone failed:", result.message)
    return { ok: false, error: "Could not block that phone number. Try again." }
  }

  revalidatePath(
    `/dashboard/${input.workspaceSlug}/stores/${input.storeId}/blocked-phones`
  )
  revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}`)

  return { ok: true, message: "Phone number blocked." }
}

export async function removeBlockedPhone(input: {
  workspaceSlug: string
  storeId: string
  blockedPhoneId: string
}): Promise<OrderOpsActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "order.manage"
  )

  let result: Awaited<ReturnType<typeof removeBlockedPhoneFromDb>>

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        removeBlockedPhoneFromDb(
          client,
          workspace.id,
          input.storeId,
          input.blockedPhoneId
        )
    )
  } catch (error) {
    result = { ok: false, message: databaseError(error).message }
  }

  if (!result.ok) {
    return {
      ok: false,
      error:
        result.code === "P4040"
          ? "That blocked phone could not be found."
          : "Could not unblock that phone number. Try again.",
    }
  }

  revalidatePath(
    `/dashboard/${input.workspaceSlug}/stores/${input.storeId}/blocked-phones`
  )
  revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}`)

  return { ok: true, message: "Phone number unblocked." }
}
