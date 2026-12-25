import { getCurrentUser } from "@/lib/auth/session"
import { withTenantTransaction } from "@/lib/db/tenant"

import {
  EMPTY_PHONE_HISTORY,
  type PhoneHistory,
  type PhoneHistorySummary,
} from "./history"
import { computeRiskAssessment } from "./risk"
import {
  countActiveLowStockAlertsFromDb,
  getDuplicateFlagForOrderFromDb,
  getDuplicateFlagsForOrdersFromDb,
  getOrderForPrintFromDb,
  getPhoneHistoryFromDb,
  getStorePhoneRiskFromDb,
  isPhoneBlockedFromDb,
  listBlockedPhonesFromDb,
  listConfirmationQueueFromDb,
  listCustomerPhoneHistoriesFromDb,
  listLowStockAlertsFromDb,
  listOrderCallAttemptsFromDb,
  type StorePhoneRiskResult,
} from "./repository"
import type {
  BlockedPhone,
  CallQueueOrder,
  DuplicateOrderFlag,
  LowStockAlert,
  OrderCallAttempt,
  OrderConfirmationState,
  PrintOrderData,
} from "./types"

export type {
  BlockedPhone,
  CallQueueOrder,
  DuplicateOrderFlag,
  LowStockAlert,
  OrderCallAttempt,
  OrderConfirmationState,
  PrintOrderData,
  StorePhoneRiskResult,
}
export type { PhoneHistory, PhoneHistorySummary }

const EMPTY_RISK: StorePhoneRiskResult = {
  risk: computeRiskAssessment({
    totalOrders: 0,
    returnedOrders: 0,
    duplicateFlags: 0,
    incompleteCount: 0,
  }),
  totalOrders: 0,
  returnedOrders: 0,
  duplicateFlags: 0,
  incompleteCount: 0,
  windowMinutes: 60,
}

export async function listCallQueue(
  workspaceId: string,
  state?: OrderConfirmationState
): Promise<CallQueueOrder[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listConfirmationQueueFromDb(client, workspaceId, state)
    )
  } catch {
    return []
  }
}

export async function listOrderCallAttempts(
  workspaceId: string,
  orderId: string
): Promise<OrderCallAttempt[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listOrderCallAttemptsFromDb(client, workspaceId, orderId)
    )
  } catch {
    return []
  }
}

export async function getDuplicateFlagsForOrders(
  workspaceId: string,
  orderIds: readonly string[]
): Promise<Record<string, DuplicateOrderFlag>> {
  const user = await getCurrentUser()

  if (!user) {
    return {}
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getDuplicateFlagsForOrdersFromDb(client, workspaceId, orderIds)
    )
  } catch {
    return {}
  }
}

export async function getDuplicateFlagForOrder(
  workspaceId: string,
  orderId: string
): Promise<DuplicateOrderFlag | null> {
  const user = await getCurrentUser()

  if (!user) {
    return null
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getDuplicateFlagForOrderFromDb(client, workspaceId, orderId)
    )
  } catch {
    return null
  }
}

export async function getPhoneHistory(
  workspaceId: string,
  phone: string | null | undefined
): Promise<PhoneHistory> {
  const user = await getCurrentUser()

  if (!user) {
    return { phone: "", summary: { ...EMPTY_PHONE_HISTORY }, orders: [] }
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getPhoneHistoryFromDb(client, workspaceId, phone)
    )
  } catch {
    return { phone: "", summary: { ...EMPTY_PHONE_HISTORY }, orders: [] }
  }
}

export async function listCustomerPhoneHistories(
  workspaceId: string,
  phones: readonly (string | null | undefined)[]
): Promise<Record<string, PhoneHistorySummary>> {
  const user = await getCurrentUser()

  if (!user) {
    return {}
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listCustomerPhoneHistoriesFromDb(client, workspaceId, phones)
    )
  } catch {
    return {}
  }
}

export async function getStorePhoneRisk(
  workspaceId: string,
  storeId: string,
  phone: string | null | undefined
): Promise<StorePhoneRiskResult> {
  const user = await getCurrentUser()

  if (!user) {
    return EMPTY_RISK
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getStorePhoneRiskFromDb(client, workspaceId, storeId, phone)
    )
  } catch {
    return EMPTY_RISK
  }
}

export async function listLowStockAlerts(
  workspaceId: string,
  options: { activeOnly?: boolean } = {}
): Promise<LowStockAlert[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listLowStockAlertsFromDb(client, workspaceId, options)
    )
  } catch {
    return []
  }
}

export async function countLowStockAlerts(workspaceId: string): Promise<number> {
  const user = await getCurrentUser()

  if (!user) {
    return 0
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => countActiveLowStockAlertsFromDb(client, workspaceId)
    )
  } catch {
    return 0
  }
}

export async function listBlockedPhones(
  workspaceId: string,
  storeId: string
): Promise<BlockedPhone[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listBlockedPhonesFromDb(client, workspaceId, storeId)
    )
  } catch {
    return []
  }
}

export async function isPhoneBlocked(
  workspaceId: string,
  storeId: string,
  phone: string | null | undefined
): Promise<boolean> {
  const user = await getCurrentUser()

  if (!user) {
    return false
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => isPhoneBlockedFromDb(client, workspaceId, storeId, phone)
    )
  } catch {
    return false
  }
}

export async function getOrderForPrint(
  workspaceId: string,
  orderId: string
): Promise<PrintOrderData | null> {
  const user = await getCurrentUser()

  if (!user) {
    return null
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getOrderForPrintFromDb(client, workspaceId, orderId)
    )
  } catch {
    return null
  }
}
