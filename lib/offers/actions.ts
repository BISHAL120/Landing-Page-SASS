"use server"

import { revalidatePath } from "next/cache"

import { databaseError } from "@/lib/db/errors"
import { withTenantTransaction } from "@/lib/db/tenant"
import { normalizeCouponCode } from "@/lib/offers/coupons"
import {
  createCouponFromDb,
  deleteCouponFromDb,
  setCouponActiveFromDb,
  setIncompleteOrderStatusFromDb,
  updateCouponFromDb,
} from "@/lib/offers/repository"
import { couponFormSchema } from "@/lib/offers/schema"
import { dhakaLocalToIso } from "@/lib/offers/time"
import type { IncompleteOrderStatus } from "@/lib/offers/types"
import { toMinorUnits } from "@/lib/stores/schema"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

export type OfferActionResult =
  | { ok: true; id?: string }
  | { ok: false; error: string }

function mutationError(code: string | undefined): string {
  if (code === "23505") {
    return "That coupon code is already used in this store."
  }

  if (code === "42501") {
    return "You do not have permission to change coupons for this store."
  }

  if (code === "23514" || code === "22023") {
    return "Check the coupon details and try again."
  }

  if (code === "P4040") {
    return "That coupon could not be found."
  }

  return "Could not save the coupon. Try again."
}

export async function saveCoupon(input: {
  workspaceSlug: string
  storeId: string
  couponId?: string | null
  values: unknown
}): Promise<OfferActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "store.manage"
  )

  const parsed = couponFormSchema.safeParse(input.values)

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Check the coupon and try again.",
    }
  }

  const values = parsed.data
  const expiresAt = values.expiresAt ? dhakaLocalToIso(values.expiresAt) : null

  if (values.expiresAt && !expiresAt) {
    return { ok: false, error: "Enter a valid expiry date and time." }
  }

  const fields = {
    code: normalizeCouponCode(values.code),
    discountType: values.discountType,
    percentOff: values.discountType === "PERCENT" ? values.percentOff : null,
    amountOffMinor:
      values.discountType === "FIXED" && values.amountOff !== null
        ? toMinorUnits(values.amountOff)
        : null,
    minOrderMinor: values.minOrder === null ? 0 : toMinorUnits(values.minOrder),
    maxDiscountMinor:
      values.discountType === "PERCENT" && values.maxDiscount !== null
        ? toMinorUnits(values.maxDiscount)
        : null,
    maxRedemptions: values.maxRedemptions,
    perPhoneLimit: values.perPhoneLimit,
    expiresAt,
    isActive: values.isActive,
  }

  let result

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        input.couponId
          ? updateCouponFromDb(
              client,
              workspace.id,
              input.storeId,
              input.couponId,
              fields
            )
          : createCouponFromDb(client, {
              ...fields,
              workspaceId: workspace.id,
              storeId: input.storeId,
              createdBy: user.id,
            })
    )
  } catch (error) {
    result = {
      ok: false as const,
      code: databaseError(error).code,
      message: databaseError(error).message,
    }
  }

  if (!result.ok) {
    console.error("[offers] coupon save failed:", result.message)
    return { ok: false, error: mutationError(result.code) }
  }

  revalidatePath(
    `/dashboard/${input.workspaceSlug}/stores/${input.storeId}/coupons`
  )
  revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}`)

  return { ok: true, id: result.id }
}

export async function toggleCouponActive(input: {
  workspaceSlug: string
  storeId: string
  couponId: string
  isActive: boolean
}): Promise<OfferActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "store.manage"
  )

  let result

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        setCouponActiveFromDb(
          client,
          workspace.id,
          input.storeId,
          input.couponId,
          input.isActive === true
        )
    )
  } catch (error) {
    result = {
      ok: false as const,
      code: databaseError(error).code,
      message: databaseError(error).message,
    }
  }

  if (!result.ok) {
    return { ok: false, error: mutationError(result.code) }
  }

  revalidatePath(
    `/dashboard/${input.workspaceSlug}/stores/${input.storeId}/coupons`
  )

  return { ok: true, id: result.id }
}

export async function deleteCoupon(input: {
  workspaceSlug: string
  storeId: string
  couponId: string
}): Promise<OfferActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "store.manage"
  )

  let result

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        deleteCouponFromDb(
          client,
          workspace.id,
          input.storeId,
          input.couponId
        )
    )
  } catch (error) {
    result = {
      ok: false as const,
      code: databaseError(error).code,
      message: databaseError(error).message,
    }
  }

  if (!result.ok) {
    return { ok: false, error: mutationError(result.code) }
  }

  revalidatePath(
    `/dashboard/${input.workspaceSlug}/stores/${input.storeId}/coupons`
  )

  return { ok: true, id: result.id }
}

export async function setIncompleteOrderStatus(input: {
  workspaceSlug: string
  incompleteOrderId: string
  status: IncompleteOrderStatus
}): Promise<OfferActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "order.manage"
  )

  if (input.status !== "NEW" && input.status !== "RECOVERED") {
    return { ok: false, error: "Unknown status." }
  }

  let result: Awaited<ReturnType<typeof setIncompleteOrderStatusFromDb>>

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        setIncompleteOrderStatusFromDb(
          client,
          workspace.id,
          input.incompleteOrderId,
          input.status
        )
    )
  } catch (error) {
    console.error(
      "[offers] could not update incomplete order:",
      databaseError(error).message
    )
    return { ok: false, error: "Could not update the lead. Try again." }
  }

  if (!result.ok) {
    return {
      ok: false,
      error:
        result.reason === "not_found"
          ? "That lead could not be found."
          : "Could not update the lead. Try again.",
    }
  }

  revalidatePath(`/dashboard/${input.workspaceSlug}/incomplete-orders`)

  return { ok: true }
}
