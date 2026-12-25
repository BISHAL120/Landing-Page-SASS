import type { OrderConfirmationState } from "./workflow"
import type { InvoiceItemModel, InvoiceOrderModel, InvoiceStoreModel } from "./invoice"

export type { OrderConfirmationState }

export type OrderCallAttempt = {
  id: string
  workspaceId: string
  storeId: string
  orderId: string
  callerId: string | null
  callerLabel: string
  note: string
  createdAt: string
}

export type CallQueueOrder = {
  id: string
  publicId: string
  status: string
  confirmationState: OrderConfirmationState
  customerName: string | null
  customerEmail: string
  customerPhone: string | null
  totalMinor: number
  currency: string
  createdAt: string
  storeId: string
  storeName: string
}

export type LowStockAlert = {
  id: string
  workspaceId: string
  storeId: string
  storeName: string
  productId: string
  productTitle: string
  productAvailability: string
  stockQuantity: number
  threshold: number
  status: "ACTIVE" | "RESOLVED"
  triggeredAt: string
  lastTriggeredAt: string
  resolvedAt: string | null
}

export type BlockedPhone = {
  id: string
  workspaceId: string
  storeId: string
  phone: string
  reason: string | null
  createdBy: string | null
  createdAt: string
}

export type PrintOrderData = {
  order: InvoiceOrderModel & {
    id: string
    storeId: string
    confirmationState: OrderConfirmationState
  }
  items: InvoiceItemModel[]
  store: InvoiceStoreModel
}

export type StorePhoneRisk = {
  orderIds: string[]
}

export type DuplicateOrderFlag = {
  orderId: string
  reasons: ("SAME_AMOUNT" | "SAME_PRODUCT")[]
  matchingOrderIds: string[]
  windowMinutes: number
}
