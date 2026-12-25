import type { CodAdvanceStatus, CodDeliveryZone } from "./cod"
import type { OrderConfirmationState } from "@/lib/orderops/workflow"

type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type OrderStatus =
  | "DRAFT"
  | "PENDING_PAYMENT"
  | "PENDING_CONFIRMATION"
  | "PAID"
  | "PROCESSING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "REFUND_PENDING"
  | "REFUNDED"

export type PaymentMethod = "provider" | "cod"

export type PaymentAttemptStatus =
  | "CREATED"
  | "PENDING"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED"
  | "EXPIRED"

export type RefundStatus =
  | "PENDING"
  | "PROCESSING"
  | "REFUNDED"
  | "FAILED"
  | "CANCELLED"

export type OrderRow = {
  id: string
  workspace_id: string
  store_id: string
  customer_id: string | null
  public_id: string
  status: OrderStatus
  currency: string
  subtotal_minor: number
  total_minor: number
  discount_minor: number
  coupon_id: string | null
  coupon_code: string | null
  customer_email: string
  customer_name: string | null
  customer_phone: string | null
  customer_notes: string | null
  consent: Json
  usage_reservation_id: string | null
  idempotency_key: string
  paid_at: string | null
  failed_at: string | null
  cancelled_at: string | null
  created_at: string
  updated_at: string
  order_sequence: number | null
  period_start: string | null
  payment_method: PaymentMethod
  delivery_zone: CodDeliveryZone | null
  delivery_address: string | null
  delivery_charge_minor: number
  advance_minor: number
  advance_status: CodAdvanceStatus
  advance_trx_id: string | null
  advance_sender: string | null
  advance_verified_at: string | null
  advance_verified_by: string | null
  amount_due_minor: number | null
  confirmation_state: OrderConfirmationState
  confirmation_note: string | null
  confirmation_updated_at: string | null
  confirmation_updated_by: string | null
}

export type OrderItemRow = {
  id: string
  workspace_id: string
  order_id: string
  store_id: string
  product_id: string | null
  variant_id: string | null
  title: string
  variant_label: string | null
  quantity: number
  unit_price_minor: number
  line_total_minor: number
  currency: string
  created_at: string
}

export type OrderStatusHistoryRow = {
  id: string
  workspace_id: string
  order_id: string
  from_status: OrderStatus | null
  to_status: OrderStatus
  reason: string | null
  changed_by: string | null
  created_at: string
}

export type PaymentAttemptRow = {
  id: string
  workspace_id: string
  store_id: string
  order_id: string
  provider_key: string
  provider_reference: string | null
  status: PaymentAttemptStatus
  amount_minor: number
  currency: string
  return_url: string | null
  cancel_url: string | null
  provider_metadata: Json
  idempotency_key: string
  expires_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
  provider_transaction_id: string | null
}

export type OrderRefundRow = {
  id: string
  workspace_id: string
  store_id: string
  order_id: string
  payment_attempt_id: string | null
  provider_key: string
  provider_reference: string | null
  refund_reference: string
  provider_refund_id: string | null
  provider_transaction_id: string | null
  amount_minor: number
  currency: string
  status: RefundStatus
  reason: string
  previous_order_status: OrderStatus
  requested_by: string | null
  last_error: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
}

export type CustomerRow = {
  id: string
  workspace_id: string
  email: string
  email_normalized: string | null
  name: string | null
  phone: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

/**
 * Page size for the order and customer lists.
 *
 * A page rather than everything: an unlimited plan can hold an unbounded number
 * of orders, and the list is read on every visit. Matches nothing in particular -
 * it is simply more rows than fit on a screen and few enough to render at once.
 */
export const LIST_PAGE_SIZE = 25

/**
 * Commerce figures for the workspace overview.
 *
 * Read through one aggregate function rather than by counting tables from the
 * client: the counts span every store in the workspace, and revenue has to be
 * summed in the database rather than by pulling every paid order into the
 * application.
 */
export type CommerceSummary = {
  ordersTotal: number
  ordersAwaitingPayment: number
  ordersPaid: number
  /**
   * Orders past the plan's monthly limit. Counted, never described.
   *
   * Non-zero is the whole upgrade prompt: it is the only trace a merchant has
   * that a sale happened beyond the line they can see.
   */
  ordersWithheld: number
  customersTotal: number
  /** Paid revenue by currency: `{ BDT: 12500 }` is ৳125.00. */
  revenueByCurrency: Record<string, number>
}

export type OrderSummary = {
  id: string
  publicId: string
  status: OrderStatus
  currency: string
  totalMinor: number
  createdAt: string
  paidAt: string | null
  /** As given at checkout, not the customer record: an order keeps its own copy. */
  customerName: string | null
  customerEmail: string
  storeName: string
  paymentMethod: PaymentMethod
  deliveryZone: CodDeliveryZone | null
  advanceMinor: number
  advanceStatus: CodAdvanceStatus
  amountDueMinor: number
  confirmationState: OrderConfirmationState
}

export type OrderListResult = {
  orders: OrderSummary[]
  /** Total matching rows, not the size of this page. */
  total: number
}

export type OrderDetail = {
  order: OrderRow
  items: OrderItemRow[]
  /** Oldest first: it reads as a sequence, which is what a history is. */
  history: OrderStatusHistoryRow[]
  /** Newest first: the current attempt is the one that matters. */
  attempts: PaymentAttemptRow[]
  /**
   * Newest first. At most one is live - the database allows a single non-failed
   * refund per order - so a caller reading `refunds[0]` is reading the one that
   * decides whether the order can be refunded again.
   */
  refunds: OrderRefundRow[]
  customer: Pick<
    CustomerRow,
    "id" | "name" | "email" | "phone" | "notes"
  > | null
  store: { id: string; name: string; subdomain: string } | null
}

export type CustomerSummary = {
  id: string
  name: string | null
  email: string
  phone: string | null
  createdAt: string
  orderCount: number
  lastOrderAt: string | null
}

export type CustomerListResult = {
  customers: CustomerSummary[]
  total: number
}

export type CustomerDetail = {
  customer: CustomerRow
  orders: OrderSummary[]
}
