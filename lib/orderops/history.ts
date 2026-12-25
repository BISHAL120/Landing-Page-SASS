export type PhoneHistoryOrder = {
  id: string
  publicId: string
  status: string
  totalMinor: number
  paidAt: string | null
  createdAt: string
  storeId: string
  storeName: string
}

export type PhoneHistorySummary = {
  totalOrders: number
  deliveredCount: number
  returnedCount: number
  totalSpentMinor: number
}

export type PhoneHistory = {
  phone: string
  summary: PhoneHistorySummary
  orders: PhoneHistoryOrder[]
}

const DELIVERED_STATUSES = new Set(["COMPLETED"])
const RETURNED_STATUSES = new Set(["REFUNDED"])
const NON_SPEND_STATUSES = new Set([
  "REFUNDED",
  "REFUND_PENDING",
  "CANCELLED",
  "FAILED",
])

export function isDeliveredOrderStatus(status: string): boolean {
  return DELIVERED_STATUSES.has(status)
}

export function isReturnedOrderStatus(status: string): boolean {
  return RETURNED_STATUSES.has(status)
}

/**
 * Sums an order's value into "total spent" only when it was actually paid and
 * not subsequently refunded or cancelled.
 */
export function countsTowardTotalSpent(order: {
  status: string
  paidAt: string | null
}): boolean {
  return order.paidAt !== null && !NON_SPEND_STATUSES.has(order.status)
}

export function aggregatePhoneHistory(
  orders: readonly PhoneHistoryOrder[]
): PhoneHistorySummary {
  let deliveredCount = 0
  let returnedCount = 0
  let totalSpentMinor = 0

  for (const order of orders) {
    if (isDeliveredOrderStatus(order.status)) {
      deliveredCount += 1
    }

    if (isReturnedOrderStatus(order.status)) {
      returnedCount += 1
    }

    if (countsTowardTotalSpent(order)) {
      totalSpentMinor += order.totalMinor
    }
  }

  return {
    totalOrders: orders.length,
    deliveredCount,
    returnedCount,
    totalSpentMinor,
  }
}

export function buildPhoneHistory(
  phone: string,
  orders: readonly PhoneHistoryOrder[]
): PhoneHistory {
  const sorted = [...orders].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  )

  return {
    phone,
    summary: aggregatePhoneHistory(sorted),
    orders: sorted,
  }
}

export const EMPTY_PHONE_HISTORY: PhoneHistorySummary = {
  totalOrders: 0,
  deliveredCount: 0,
  returnedCount: 0,
  totalSpentMinor: 0,
}
