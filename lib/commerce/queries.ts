import { getCurrentUser } from "@/lib/auth/session"
import { withTenantTransaction } from "@/lib/db/tenant"

import {
  getCommerceSummaryFromDb,
  getCustomerDetailFromDb,
  getOrderDetailFromDb,
  isOrderWithheldFromDb,
  listCustomersFromDb,
  listOrdersFromDb,
} from "./repository"
import type {
  CommerceSummary,
  CustomerDetail,
  CustomerListResult,
  OrderDetail,
  OrderListResult,
  OrderRow,
  OrderStatus,
} from "./types"

export { LIST_PAGE_SIZE } from "./types"
export type {
  CommerceSummary,
  CustomerDetail,
  CustomerListResult,
  CustomerRow,
  CustomerSummary,
  OrderDetail,
  OrderItemRow,
  OrderListResult,
  OrderRefundRow,
  OrderRow,
  OrderStatus,
  OrderStatusHistoryRow,
  OrderSummary,
  PaymentAttemptRow,
} from "./types"

const EMPTY_COMMERCE_SUMMARY: CommerceSummary = {
  ordersTotal: 0,
  ordersAwaitingPayment: 0,
  ordersPaid: 0,
  ordersWithheld: 0,
  customersTotal: 0,
  revenueByCurrency: {},
}

export async function getCommerceSummary(
  workspaceId: string
): Promise<CommerceSummary> {
  const user = await getCurrentUser()

  if (!user) {
    return EMPTY_COMMERCE_SUMMARY
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getCommerceSummaryFromDb(client, workspaceId)
    )
  } catch {
    return EMPTY_COMMERCE_SUMMARY
  }
}

export async function listOrders(
  workspaceId: string,
  options: {
    status?: OrderStatus
    confirmationState?: OrderRow["confirmation_state"]
    limit?: number
    offset?: number
  } = {}
): Promise<OrderListResult> {
  const user = await getCurrentUser()

  if (!user) {
    return { orders: [], total: 0 }
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listOrdersFromDb(client, workspaceId, options)
    )
  } catch {
    return { orders: [], total: 0 }
  }
}

export async function getOrderDetail(
  workspaceId: string,
  orderId: string
): Promise<OrderDetail | null> {
  const user = await getCurrentUser()

  if (!user) {
    return null
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getOrderDetailFromDb(client, workspaceId, orderId)
    )
  } catch {
    return null
  }
}

export async function listCustomers(
  workspaceId: string,
  options: { search?: string; limit?: number; offset?: number } = {}
): Promise<CustomerListResult> {
  const user = await getCurrentUser()

  if (!user) {
    return { customers: [], total: 0 }
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listCustomersFromDb(client, workspaceId, options)
    )
  } catch {
    return { customers: [], total: 0 }
  }
}

export async function getCustomerDetail(
  workspaceId: string,
  customerId: string
): Promise<CustomerDetail | null> {
  const user = await getCurrentUser()

  if (!user) {
    return null
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getCustomerDetailFromDb(client, workspaceId, customerId)
    )
  } catch {
    return null
  }
}

export async function isOrderWithheld(orderId: string): Promise<boolean> {
  const user = await getCurrentUser()

  if (!user) {
    return false
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, actor: "user" },
      (client) => isOrderWithheldFromDb(client, orderId)
    )
  } catch {
    return false
  }
}
