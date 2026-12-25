import { getCurrentUser } from "@/lib/auth/session"
import { withTenantTransaction } from "@/lib/db/tenant"

import {
  listCouponsFromDb,
  listIncompleteOrdersFromDb,
} from "./repository"
import type { CouponRow, IncompleteOrder, IncompleteOrderStatus } from "./types"

export type {
  CouponDiscountType,
  CouponRow,
  IncompleteOrder,
  IncompleteOrderStatus,
} from "./types"

export async function listCoupons(
  workspaceId: string,
  storeId: string
): Promise<CouponRow[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listCouponsFromDb(client, workspaceId, storeId)
    )
  } catch {
    return []
  }
}

export async function listIncompleteOrders(
  workspaceId: string,
  options: { status?: IncompleteOrderStatus; limit?: number } = {}
): Promise<IncompleteOrder[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listIncompleteOrdersFromDb(client, workspaceId, options)
    )
  } catch {
    return []
  }
}
