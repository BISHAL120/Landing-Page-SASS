import { databaseError } from "@/lib/db/errors"
import { normalizeBdPhone } from "@/lib/locale/bd"
import {
  query,
  queryOne,
  rpc,
  rpcOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import {
  toIsoString,
  toIsoStringOrNull,
} from "@/lib/db/values"

import type { CodAdvanceStatus, CodDeliveryZone } from "./cod"
import {
  LIST_PAGE_SIZE,
  type CommerceSummary,
  type CustomerDetail,
  type CustomerListResult,
  type CustomerRow,
  type OrderDetail,
  type OrderItemRow,
  type OrderListResult,
  type OrderRefundRow,
  type OrderRow,
  type OrderStatus,
  type OrderStatusHistoryRow,
  type OrderSummary,
  type PaymentAttemptRow,
  type PaymentMethod,
} from "./types"

type CommerceSummaryRow = {
  orders_total: number | null
  orders_awaiting_payment: number | null
  orders_paid: number | null
  orders_withheld: number | null
  customers_total: number | null
  revenue_by_currency: unknown
}

const EMPTY_COMMERCE_SUMMARY: CommerceSummary = {
  ordersTotal: 0,
  ordersAwaitingPayment: 0,
  ordersPaid: 0,
  ordersWithheld: 0,
  customersTotal: 0,
  revenueByCurrency: {},
}

function mapOrderRow(row: OrderRow): OrderRow {
  return {
    ...row,
    payment_method: row.payment_method ?? "provider",
    delivery_zone: row.delivery_zone ?? null,
    delivery_address: row.delivery_address ?? null,
    delivery_charge_minor: row.delivery_charge_minor ?? 0,
    advance_minor: row.advance_minor ?? 0,
    advance_status: row.advance_status ?? "NONE",
    advance_trx_id: row.advance_trx_id ?? null,
    advance_sender: row.advance_sender ?? null,
    advance_verified_at: toIsoStringOrNull(row.advance_verified_at ?? null),
    advance_verified_by: row.advance_verified_by ?? null,
    amount_due_minor: row.amount_due_minor ?? row.total_minor,
    confirmation_state: row.confirmation_state ?? "PENDING_CALL",
    paid_at: toIsoStringOrNull(row.paid_at),
    failed_at: toIsoStringOrNull(row.failed_at),
    cancelled_at: toIsoStringOrNull(row.cancelled_at),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
    period_start: toIsoStringOrNull(row.period_start),
    confirmation_updated_at: toIsoStringOrNull(row.confirmation_updated_at),
  }
}

function mapOrderItemRow(row: OrderItemRow): OrderItemRow {
  return { ...row, created_at: toIsoString(row.created_at) }
}

function mapHistoryRow(row: OrderStatusHistoryRow): OrderStatusHistoryRow {
  return { ...row, created_at: toIsoString(row.created_at) }
}

function mapAttemptRow(row: PaymentAttemptRow): PaymentAttemptRow {
  return {
    ...row,
    expires_at: toIsoStringOrNull(row.expires_at),
    completed_at: toIsoStringOrNull(row.completed_at),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  }
}

function mapRefundRow(row: OrderRefundRow): OrderRefundRow {
  return {
    ...row,
    completed_at: toIsoStringOrNull(row.completed_at),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  }
}

function mapCustomerRow(row: CustomerRow): CustomerRow {
  return {
    ...row,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  }
}

type OrderSummaryRow = Pick<
  OrderRow,
  | "id"
  | "public_id"
  | "status"
  | "currency"
  | "total_minor"
  | "created_at"
  | "paid_at"
  | "customer_name"
  | "customer_email"
> & {
  store_name?: string | null
  payment_method?: OrderRow["payment_method"] | null
  delivery_zone?: OrderRow["delivery_zone"]
  advance_minor?: number | null
  advance_status?: OrderRow["advance_status"] | null
  amount_due_minor?: number | null
  confirmation_state?: OrderRow["confirmation_state"] | null
}

function mapOrderSummaryRow(row: OrderSummaryRow): OrderSummary {
  return {
    id: row.id,
    publicId: row.public_id,
    status: row.status,
    currency: row.currency,
    totalMinor: row.total_minor,
    createdAt: toIsoString(row.created_at),
    paidAt: toIsoStringOrNull(row.paid_at),
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    storeName: row.store_name ?? "",
    paymentMethod: row.payment_method ?? "provider",
    deliveryZone: row.delivery_zone ?? null,
    advanceMinor: row.advance_minor ?? 0,
    advanceStatus: row.advance_status ?? "NONE",
    amountDueMinor: row.amount_due_minor ?? row.total_minor,
    confirmationState: row.confirmation_state ?? "PENDING_CALL",
  }
}

export async function getCommerceSummaryFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<CommerceSummary> {
  try {
    const rows = await rpc<CommerceSummaryRow>(
      client,
      "workspace_commerce_summary",
      [workspaceId]
    )
    const row = rows[0]

    if (!row) {
      return EMPTY_COMMERCE_SUMMARY
    }

    return {
      ordersTotal: row.orders_total ?? 0,
      ordersAwaitingPayment: row.orders_awaiting_payment ?? 0,
      ordersPaid: row.orders_paid ?? 0,
      ordersWithheld: row.orders_withheld ?? 0,
      customersTotal: row.customers_total ?? 0,
      revenueByCurrency: (row.revenue_by_currency ?? {}) as Record<
        string,
        number
      >,
    }
  } catch {
    return EMPTY_COMMERCE_SUMMARY
  }
}

export async function listOrdersFromDb(
  client: QueryClient,
  workspaceId: string,
  options: {
    status?: OrderStatus
    confirmationState?: OrderRow["confirmation_state"]
    limit?: number
    offset?: number
  } = {}
): Promise<OrderListResult> {
  try {
    const limit = options.limit ?? LIST_PAGE_SIZE
    const offset = options.offset ?? 0
    const params: unknown[] = [workspaceId]
    const conditions = ["o.workspace_id = $1"]

    if (options.status) {
      params.push(options.status)
      conditions.push(`o.status = $${params.length}`)
    }

    if (options.confirmationState) {
      params.push(options.confirmationState)
      conditions.push(`o.confirmation_state = $${params.length}`)
    }

    const where = conditions.join(" and ")

    const countRows = await query<{ total: number }>(
      client,
      `select count(*)::int as total
       from public.orders o
       where ${where}`,
      params
    )

    const pageParams = [...params, limit, offset]
    const rows = await query<OrderSummaryRow>(
      client,
      `select o.id, o.public_id, o.status, o.currency, o.total_minor,
              o.created_at, o.paid_at, o.customer_name, o.customer_email,
              o.payment_method, o.delivery_zone, o.advance_minor,
              o.advance_status, o.amount_due_minor, o.confirmation_state,
              s.name as store_name
       from public.orders o
       left join public.stores s
         on s.id = o.store_id and s.workspace_id = o.workspace_id
       where ${where}
       order by o.created_at desc, o.id desc
       limit $${params.length + 1} offset $${params.length + 2}`,
      pageParams
    )

    return {
      orders: rows.map(mapOrderSummaryRow),
      total: countRows[0]?.total ?? 0,
    }
  } catch {
    return { orders: [], total: 0 }
  }
}

export async function getOrderDetailFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string
): Promise<OrderDetail | null> {
  try {
    const orderRow = await queryOne<OrderRow>(
      client,
      `select *
       from public.orders
       where workspace_id = $1 and id = $2`,
      [workspaceId, orderId]
    )

    if (!orderRow) {
      return null
    }

    const items = await query<OrderItemRow>(
      client,
      `select *
       from public.order_items
       where workspace_id = $1 and order_id = $2
       order by created_at asc, id asc`,
      [workspaceId, orderId]
    )

    const history = await query<OrderStatusHistoryRow>(
      client,
      `select *
       from public.order_status_history
       where workspace_id = $1 and order_id = $2`,
      [workspaceId, orderId]
    )

    const attempts = await query<PaymentAttemptRow>(
      client,
      `select *
       from public.payment_attempts
       where workspace_id = $1 and order_id = $2`,
      [workspaceId, orderId]
    )

    const refunds = await query<OrderRefundRow>(
      client,
      `select *
       from public.order_refunds
       where workspace_id = $1 and order_id = $2`,
      [workspaceId, orderId]
    )

    const customer = orderRow.customer_id
      ? await queryOne<Pick<CustomerRow, "id" | "name" | "email" | "phone" | "notes">>(
          client,
          `select id, name, email, phone, notes
           from public.customers
           where workspace_id = $1 and id = $2`,
          [workspaceId, orderRow.customer_id]
        )
      : null

    const store = await queryOne<{
      id: string
      name: string
      subdomain: string
    }>(
      client,
      `select id, name, subdomain
       from public.stores
       where workspace_id = $1 and id = $2`,
      [workspaceId, orderRow.store_id]
    )

    const byOldestFirst = <T extends { created_at: string }>(rows: T[]) =>
      [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))

    const mappedHistory = history.map(mapHistoryRow)
    const mappedAttempts = attempts.map(mapAttemptRow)
    const mappedRefunds = refunds.map(mapRefundRow)

    return {
      order: mapOrderRow(orderRow),
      items: items.map(mapOrderItemRow),
      history: byOldestFirst(mappedHistory),
      attempts: byOldestFirst(mappedAttempts).reverse(),
      refunds: byOldestFirst(mappedRefunds).reverse(),
      customer: customer ?? null,
      store: store ?? null,
    }
  } catch {
    return null
  }
}

export async function listCustomersFromDb(
  client: QueryClient,
  workspaceId: string,
  options: { search?: string; limit?: number; offset?: number } = {}
): Promise<CustomerListResult> {
  try {
    const limit = options.limit ?? LIST_PAGE_SIZE
    const offset = options.offset ?? 0
    const search = options.search?.trim()
    const params: unknown[] = [workspaceId]
    const conditions = ["c.workspace_id = $1"]

    if (search) {
      params.push(`%${search.toLowerCase()}%`)
      const searchConditions = [
        `c.email_normalized ilike $${params.length}`,
        `coalesce(c.phone, '') ilike $${params.length}`,
      ]
      const normalizedPhone = normalizeBdPhone(search)

      if (normalizedPhone) {
        params.push(normalizedPhone)
        searchConditions.push(
          `public.normalize_bd_phone(c.phone) = $${params.length}`
        )
      }

      conditions.push(`(${searchConditions.join(" or ")})`)
    }

    const where = conditions.join(" and ")

    const countRows = await query<{ total: number }>(
      client,
      `select count(*)::int as total
       from public.customers c
       where ${where}`,
      params
    )

    const pageParams = [...params, limit, offset]
    const rows = await query<
      Pick<CustomerRow, "id" | "name" | "email" | "phone" | "created_at">
    >(
      client,
      `select c.id, c.name, c.email, c.phone, c.created_at
       from public.customers c
       where ${where}
       order by c.created_at desc, c.id desc
       limit $${params.length + 1} offset $${params.length + 2}`,
      pageParams
    )

    const ids = rows.map((row) => row.id)
    const orders = ids.length
      ? await query<{ customer_id: string | null; created_at: string }>(
          client,
          `select customer_id, created_at
           from public.orders
           where workspace_id = $1 and customer_id = any($2::uuid[])`,
          [workspaceId, ids]
        )
      : []

    const byCustomer = new Map<string, { count: number; last: string | null }>()

    for (const order of orders) {
      if (!order.customer_id) {
        continue
      }

      const createdAt = toIsoString(order.created_at)
      const entry = byCustomer.get(order.customer_id) ?? {
        count: 0,
        last: null,
      }

      entry.count += 1

      if (!entry.last || createdAt > entry.last) {
        entry.last = createdAt
      }

      byCustomer.set(order.customer_id, entry)
    }

    return {
      customers: rows.map((row) => {
        const stats = byCustomer.get(row.id)

        return {
          id: row.id,
          name: row.name,
          email: row.email,
          phone: row.phone,
          createdAt: toIsoString(row.created_at),
          orderCount: stats?.count ?? 0,
          lastOrderAt: stats?.last ?? null,
        }
      }),
      total: countRows[0]?.total ?? 0,
    }
  } catch {
    return { customers: [], total: 0 }
  }
}

export async function getCustomerDetailFromDb(
  client: QueryClient,
  workspaceId: string,
  customerId: string
): Promise<CustomerDetail | null> {
  try {
    const customer = await queryOne<CustomerRow>(
      client,
      `select *
       from public.customers
       where workspace_id = $1 and id = $2`,
      [workspaceId, customerId]
    )

    if (!customer) {
      return null
    }

    const orders = await query<OrderSummaryRow>(
      client,
      `select o.id, o.public_id, o.status, o.currency, o.total_minor,
              o.created_at, o.paid_at, o.customer_name, o.customer_email,
              o.payment_method, o.delivery_zone, o.advance_minor,
              o.advance_status, o.amount_due_minor, o.confirmation_state,
              s.name as store_name
       from public.orders o
       left join public.stores s
         on s.id = o.store_id and s.workspace_id = o.workspace_id
       where o.workspace_id = $1 and o.customer_id = $2
       order by o.created_at desc, o.id desc`,
      [workspaceId, customerId]
    )

    return {
      customer: mapCustomerRow(customer),
      orders: orders.map(mapOrderSummaryRow),
    }
  } catch {
    return null
  }
}

export async function isOrderWithheldFromDb(
  client: QueryClient,
  orderId: string
): Promise<boolean> {
  try {
    const value = await rpcScalar<boolean>(client, "is_order_withheld", [
      orderId,
    ])
    return value === true
  } catch {
    return false
  }
}

export type UpdateFulfillmentResult =
  | { ok: true }
  | { ok: false; code?: string; message: string }

export async function updateOrderFulfillmentFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string,
  nextStatus: "PROCESSING" | "COMPLETED",
  note: string | null
): Promise<UpdateFulfillmentResult> {
  try {
    const order = await queryOne<{ workspace_id: string }>(
      client,
      `select workspace_id
       from public.orders
       where id = $1 and workspace_id = $2`,
      [orderId, workspaceId]
    )

    if (!order) {
      return {
        ok: false,
        code: "42501",
        message: "Not authorized to update this order",
      }
    }

    await rpc(client, "update_order_fulfillment", [
      orderId,
      nextStatus,
      note,
    ])

    return { ok: true }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export type VerifyCodAdvanceResult =
  | { ok: true }
  | { ok: false; code?: string; message: string }

/**
 * Marks the customer's COD advance as verified for one order in the actor's
 * workspace. The RPC performs the ADMIN/OWNER check and writes the audit row;
 * the workspace-scoped lookup here makes a cross-tenant id fail closed first.
 */
export async function verifyCodAdvanceFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string
): Promise<VerifyCodAdvanceResult> {
  try {
    const order = await queryOne<{ workspace_id: string }>(
      client,
      `select workspace_id
       from public.orders
       where id = $1 and workspace_id = $2`,
      [orderId, workspaceId]
    )

    if (!order) {
      return {
        ok: false,
        code: "42501",
        message: "Not authorized to verify this advance",
      }
    }

    await rpcOne<OrderRow>(client, "verify_cod_advance", [orderId])

    return { ok: true }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export type CustomerNotesResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "error" }

export async function updateCustomerNotesFromDb(
  client: QueryClient,
  workspaceId: string,
  customerId: string,
  notes: string | null
): Promise<CustomerNotesResult> {
  try {
    const rows = await query<{ id: string }>(
      client,
      `update public.customers
       set notes = $3
       where workspace_id = $1 and id = $2
       returning id`,
      [workspaceId, customerId, notes]
    )

    return rows.length > 0 ? { ok: true } : { ok: false, reason: "not_found" }
  } catch {
    return { ok: false, reason: "error" }
  }
}

export type RefundRequestResult =
  | { ok: true; refund: OrderRefundRow }
  | { ok: false; code?: string; message: string }

export async function requestOrderRefundFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string,
  reason: string,
  requestedBy: string
): Promise<RefundRequestResult> {
  try {
    const order = await queryOne<{ workspace_id: string }>(
      client,
      `select workspace_id
       from public.orders
       where id = $1 and workspace_id = $2`,
      [orderId, workspaceId]
    )

    if (!order) {
      return {
        ok: false,
        code: "42501",
        message: "Not authorized to refund this order",
      }
    }

    const refund = await rpcOne<OrderRefundRow>(
      client,
      "request_order_refund",
      [orderId, reason, requestedBy]
    )

    if (!refund) {
      return { ok: false, message: "No refund was created" }
    }

    return { ok: true, refund: mapRefundRow(refund) }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export async function settleOrderRefundFromDb(
  client: QueryClient,
  refundId: string,
  input: {
    reportedRefundId?: string | null
    outcome: "REFUNDED" | "PROCESSING" | "FAILED"
    reportedError?: string | null
  }
): Promise<void> {
  await rpc(client, "settle_order_refund", [
    refundId,
    input.reportedRefundId ?? null,
    input.outcome,
    input.reportedError ?? null,
  ])
}

export type StorefrontOrderView = {
  public_id: string
  status: OrderStatus
  currency: string
  total_minor: number
  discount_minor: number
  coupon_code: string | null
  created_at: string
  payment_method: PaymentMethod
  delivery_zone: CodDeliveryZone | null
  delivery_charge_minor: number
  advance_minor: number
  advance_status: CodAdvanceStatus
  amount_due_minor: number
  order_items: Array<{
    title: string
    variant_label: string | null
    quantity: number
    line_total_minor: number
  }>
}

export async function getStorefrontOrderFromDb(
  client: QueryClient,
  storeId: string,
  publicId: string
): Promise<StorefrontOrderView | null> {
  try {
    const order = await queryOne<
      Pick<
        OrderRow,
        | "id"
        | "public_id"
        | "status"
        | "currency"
        | "total_minor"
        | "discount_minor"
        | "coupon_code"
        | "created_at"
      > & {
        payment_method?: PaymentMethod | null
        delivery_zone?: CodDeliveryZone | null
        delivery_charge_minor?: number | null
        advance_minor?: number | null
        advance_status?: CodAdvanceStatus | null
        amount_due_minor?: number | null
      }
    >(
      client,
      `select id, public_id, status, currency, total_minor, discount_minor,
              coupon_code, created_at,
              payment_method, delivery_zone, delivery_charge_minor,
              advance_minor, advance_status, amount_due_minor
       from public.orders
       where store_id = $1 and public_id = $2`,
      [storeId, publicId]
    )

    if (!order) {
      return null
    }

    const items = await query<{
      title: string
      variant_label: string | null
      quantity: number
      line_total_minor: number
    }>(
      client,
      `select title, variant_label, quantity, line_total_minor
       from public.order_items
       where order_id = $1 and workspace_id = (
         select workspace_id from public.orders where id = $1
       )
       order by created_at asc, id asc`,
      [order.id]
    )

    return {
      public_id: order.public_id,
      status: order.status,
      currency: order.currency,
      total_minor: order.total_minor,
      discount_minor: order.discount_minor ?? 0,
      coupon_code: order.coupon_code ?? null,
      created_at: toIsoString(order.created_at),
      payment_method: order.payment_method ?? "provider",
      delivery_zone: order.delivery_zone ?? null,
      delivery_charge_minor: order.delivery_charge_minor ?? 0,
      advance_minor: order.advance_minor ?? 0,
      advance_status: order.advance_status ?? "NONE",
      amount_due_minor: order.amount_due_minor ?? order.total_minor,
      order_items: items,
    }
  } catch {
    return null
  }
}
