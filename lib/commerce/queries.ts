import { createClient } from "@/lib/supabase/server"
import type { Database } from "@/lib/supabase/types"

export type OrderStatus = Database["public"]["Enums"]["order_status"]
export type OrderRow = Database["public"]["Tables"]["orders"]["Row"]
export type OrderItemRow = Database["public"]["Tables"]["order_items"]["Row"]
export type OrderStatusHistoryRow =
  Database["public"]["Tables"]["order_status_history"]["Row"]
export type PaymentAttemptRow =
  Database["public"]["Tables"]["payment_attempts"]["Row"]
export type OrderRefundRow =
  Database["public"]["Tables"]["order_refunds"]["Row"]
export type CustomerRow = Database["public"]["Tables"]["customers"]["Row"]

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
  /** Paid revenue by currency: `{ USD: 12500 }` is $125.00. */
  revenueByCurrency: Record<string, number>
}

const EMPTY: CommerceSummary = {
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
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("workspace_commerce_summary", {
    target_workspace_id: workspaceId,
  })

  const row = data?.[0]

  // A dashboard that cannot read its own counters should render zeros, not
  // fail: the page has plenty else to show, and an error here is not actionable
  // for a merchant.
  if (error || !row) {
    return EMPTY
  }

  return {
    ordersTotal: row.orders_total ?? 0,
    ordersAwaitingPayment: row.orders_awaiting_payment ?? 0,
    ordersPaid: row.orders_paid ?? 0,
    ordersWithheld: row.orders_withheld ?? 0,
    customersTotal: row.customers_total ?? 0,
    revenueByCurrency: (row.revenue_by_currency ?? {}) as Record<string, number>,
  }
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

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
}

export type OrderListResult = {
  orders: OrderSummary[]
  /** Total matching rows, not the size of this page. */
  total: number
}

/**
 * A page of orders, newest first.
 *
 * `count` is requested alongside the page so the list can say how many there are
 * in total rather than only how many it is showing - "25 orders" when there are
 * 300 would be a lie a merchant would act on.
 */
export async function listOrders(
  workspaceId: string,
  options: { status?: OrderStatus; limit?: number; offset?: number } = {}
): Promise<OrderListResult> {
  const supabase = await createClient()

  const limit = options.limit ?? LIST_PAGE_SIZE
  const offset = options.offset ?? 0

  let query = supabase
    .from("orders")
    .select(
      "id, public_id, status, currency, total_minor, created_at, paid_at, customer_name, customer_email, stores(name)",
      { count: "exact" }
    )
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1)

  if (options.status) {
    query = query.eq("status", options.status)
  }

  const { data, count, error } = await query

  if (error || !data) {
    return { orders: [], total: 0 }
  }

  return {
    orders: data.map((row) => {
      const store = Array.isArray(row.stores) ? row.stores[0] : row.stores

      return {
        id: row.id,
        publicId: row.public_id,
        status: row.status,
        currency: row.currency,
        totalMinor: row.total_minor,
        createdAt: row.created_at,
        paidAt: row.paid_at,
        customerName: row.customer_name,
        customerEmail: row.customer_email,
        storeName: store?.name ?? "",
      }
    }),
    total: count ?? 0,
  }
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

export async function getOrderDetail(
  workspaceId: string,
  orderId: string
): Promise<OrderDetail | null> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("orders")
    .select(
      "*, order_items(*), order_status_history(*), payment_attempts(*), order_refunds(*), customers(id, name, email, phone, notes), stores(id, name, subdomain)"
    )
    .eq("workspace_id", workspaceId)
    .eq("id", orderId)
    .maybeSingle()

  if (error || !data) {
    return null
  }

  const {
    order_items = [],
    order_status_history = [],
    payment_attempts = [],
    order_refunds = [],
    customers,
    stores,
    ...order
  } = data

  const byOldestFirst = <T extends { created_at: string }>(rows: T[]) =>
    [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))

  return {
    order: order as OrderRow,
    items: order_items ?? [],
    history: byOldestFirst(order_status_history ?? []),
    attempts: byOldestFirst(payment_attempts ?? []).reverse(),
    refunds: byOldestFirst(order_refunds ?? []).reverse(),
    customer: (Array.isArray(customers) ? customers[0] : customers) ?? null,
    store: (Array.isArray(stores) ? stores[0] : stores) ?? null,
  }
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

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

/**
 * A page of customers, newest first.
 *
 * Totals are aggregated from the page's own orders rather than read from
 * counters on the customer row: a denormalized total is one more thing that can
 * silently disagree with the orders it claims to summarize.
 */
export async function listCustomers(
  workspaceId: string,
  options: { search?: string; limit?: number; offset?: number } = {}
): Promise<CustomerListResult> {
  const supabase = await createClient()

  const limit = options.limit ?? LIST_PAGE_SIZE
  const offset = options.offset ?? 0
  const search = options.search?.trim()

  let query = supabase
    .from("customers")
    .select("id, name, email, phone, created_at", { count: "exact" })
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1)

  if (search) {
    // One column, matched with the client library's own parameter binding.
    // PostgREST's `or` argument is a filter expression rather than a value, so
    // searching two columns at once would mean interpolating a customer's name
    // into that expression; matching the address alone keeps every value opaque
    // to the parser. Merchants look customers up by the address they ordered
    // with, which is also what identifies them.
    query = query.ilike("email_normalized", `%${search.toLowerCase()}%`)
  }

  const { data, count, error } = await query

  if (error || !data) {
    return { customers: [], total: 0 }
  }

  const ids = data.map((row) => row.id)

  // One extra query for the whole page rather than one per row.
  const { data: orders } = ids.length
    ? await supabase
        .from("orders")
        .select("customer_id, created_at")
        .eq("workspace_id", workspaceId)
        .in("customer_id", ids)
    : { data: [] }

  const byCustomer = new Map<string, { count: number; last: string | null }>()

  for (const order of orders ?? []) {
    if (!order.customer_id) {
      continue
    }

    const entry = byCustomer.get(order.customer_id) ?? { count: 0, last: null }

    entry.count += 1

    if (!entry.last || order.created_at > entry.last) {
      entry.last = order.created_at
    }

    byCustomer.set(order.customer_id, entry)
  }

  return {
    customers: data.map((row) => {
      const stats = byCustomer.get(row.id)

      return {
        id: row.id,
        name: row.name,
        email: row.email,
        phone: row.phone,
        createdAt: row.created_at,
        orderCount: stats?.count ?? 0,
        lastOrderAt: stats?.last ?? null,
      }
    }),
    total: count ?? 0,
  }
}

export type CustomerDetail = {
  customer: CustomerRow
  orders: OrderSummary[]
}

export async function getCustomerDetail(
  workspaceId: string,
  customerId: string
): Promise<CustomerDetail | null> {
  const supabase = await createClient()

  const { data: customer, error } = await supabase
    .from("customers")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("id", customerId)
    .maybeSingle()

  if (error || !customer) {
    return null
  }

  const { data: orders } = await supabase
    .from("orders")
    .select(
      "id, public_id, status, currency, total_minor, created_at, paid_at, customer_name, customer_email, stores(name)"
    )
    .eq("workspace_id", workspaceId)
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false })

  return {
    customer,
    orders: (orders ?? []).map((row) => {
      const store = Array.isArray(row.stores) ? row.stores[0] : row.stores

      return {
        id: row.id,
        publicId: row.public_id,
        status: row.status,
        currency: row.currency,
        totalMinor: row.total_minor,
        createdAt: row.created_at,
        paidAt: row.paid_at,
        customerName: row.customer_name,
        customerEmail: row.customer_email,
        storeName: store?.name ?? "",
      }
    }),
  }
}

/**
 * Whether an order exists but is withheld from this workspace.
 *
 * `getOrderDetail` returns nothing for a withheld order, because RLS hides it -
 * which is indistinguishable from an order that was never there. The detail page
 * calls this to tell the two apart and show an upgrade prompt rather than a 404.
 */
export async function isOrderWithheld(orderId: string): Promise<boolean> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("is_order_withheld", {
    target_order_id: orderId,
  })

  // A failure reads as "not withheld", so a database blip shows a 404 rather
  // than claiming the merchant is over their limit.
  return !error && data === true
}
