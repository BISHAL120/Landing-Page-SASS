import { normalizeBdPhone } from "@/lib/locale/bd"
import { databaseError } from "@/lib/db/errors"
import {
  query,
  queryOne,
  rpcOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import { toIsoString, toIsoStringOrNull } from "@/lib/db/values"

import {
  findDuplicateMatches,
  normalizeDuplicatePhone,
  DEFAULT_DUPLICATE_WINDOW_MINUTES,
  type DuplicateCandidate,
} from "./duplicates"
import {
  buildPhoneHistory,
  EMPTY_PHONE_HISTORY,
  type PhoneHistory,
  type PhoneHistoryOrder,
  type PhoneHistorySummary,
} from "./history"
import { computeRiskAssessment, type RiskAssessment } from "./risk"
import type {
  BlockedPhone,
  CallQueueOrder,
  DuplicateOrderFlag,
  LowStockAlert,
  OrderCallAttempt,
  OrderConfirmationState,
  PrintOrderData,
} from "./types"

type RawRow = Record<string, unknown>

function mapCallAttemptRow(row: RawRow): OrderCallAttempt {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    storeId: row.store_id as string,
    orderId: row.order_id as string,
    callerId: (row.caller_id as string | null) ?? null,
    callerLabel: (row.caller_label as string | null) ?? "",
    note: (row.note as string | null) ?? "",
    createdAt: toIsoString(row.created_at),
  }
}

function mapBlockedPhoneRow(row: RawRow): BlockedPhone {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    storeId: row.store_id as string,
    phone: row.phone as string,
    reason: (row.reason as string | null) ?? null,
    createdBy: (row.created_by as string | null) ?? null,
    createdAt: toIsoString(row.created_at),
  }
}

function mapLowStockAlertRow(row: RawRow): LowStockAlert {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    storeId: row.store_id as string,
    storeName: (row.store_name as string | null) ?? "",
    productId: row.product_id as string,
    productTitle: (row.product_title as string | null) ?? "",
    productAvailability: (row.product_availability as string | null) ?? "",
    stockQuantity: Number(row.stock_quantity ?? 0),
    threshold: Number(row.threshold ?? 0),
    status: row.status === "RESOLVED" ? "RESOLVED" : "ACTIVE",
    triggeredAt: toIsoString(row.triggered_at),
    lastTriggeredAt: toIsoString(row.last_triggered_at),
    resolvedAt: toIsoStringOrNull(row.resolved_at),
  }
}

export type OrderOpsMutationResult =
  | { ok: true; id: string }
  | { ok: false; code?: string; message: string }

export async function setOrderConfirmationStateFromDb(
  client: QueryClient,
  orderId: string,
  state: OrderConfirmationState,
  note: string | null
): Promise<OrderOpsMutationResult> {
  try {
    const row = await rpcOne<RawRow>(
      client,
      "set_order_confirmation_state",
      [orderId, state, note]
    )

    if (!row) {
      return { ok: false, message: "No order was updated" }
    }

    return { ok: true, id: row.id as string }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export type LogCallResult =
  | { ok: true; attempt: OrderCallAttempt }
  | { ok: false; code?: string; message: string }

export async function logOrderCallFromDb(
  client: QueryClient,
  orderId: string,
  note: string,
  nextState: OrderConfirmationState | null
): Promise<LogCallResult> {
  try {
    const row = await rpcOne<RawRow>(
      client,
      "log_order_call_attempt",
      [orderId, note, nextState]
    )

    if (!row) {
      return { ok: false, message: "No call attempt was recorded" }
    }

    return { ok: true, attempt: mapCallAttemptRow(row) }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export type BulkConfirmResult =
  | { ok: true; confirmed: number }
  | { ok: false; code?: string; message: string }

export async function bulkConfirmOrdersFromDb(
  client: QueryClient,
  workspaceId: string,
  orderIds: string[],
  note: string | null
): Promise<BulkConfirmResult> {
  try {
    const confirmed = await rpcScalar<number | string>(
      client,
      "bulk_confirm_orders",
      [workspaceId, orderIds, note]
    )

    return { ok: true, confirmed: Number(confirmed ?? 0) }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export async function listOrderCallAttemptsFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string
): Promise<OrderCallAttempt[]> {
  try {
    const rows = await query<RawRow>(
      client,
      `select id::text as id, workspace_id::text as workspace_id,
              store_id::text as store_id, order_id::text as order_id,
              caller_id::text as caller_id, caller_label, note, created_at
       from public.order_call_attempts
       where workspace_id = $1 and order_id = $2
       order by created_at desc, id desc`,
      [workspaceId, orderId]
    )

    return rows.map(mapCallAttemptRow)
  } catch {
    return []
  }
}

export async function listConfirmationQueueFromDb(
  client: QueryClient,
  workspaceId: string,
  state?: OrderConfirmationState
): Promise<CallQueueOrder[]> {
  try {
    const params: unknown[] = [workspaceId]
    const stateFilter = state ? "and o.confirmation_state = $2::public.order_confirmation_state" : ""

    if (state) {
      params.push(state)
    }

    const rows = await query<RawRow>(
      client,
      `select o.id::text as id, o.public_id, o.status::text as status,
              o.confirmation_state::text as confirmation_state,
              o.customer_name, o.customer_email, o.customer_phone,
              o.total_minor, o.currency, o.created_at,
              o.store_id::text as store_id, s.name as store_name
       from public.orders o
       left join public.stores s
         on s.id = o.store_id and s.workspace_id = o.workspace_id
       where o.workspace_id = $1 ${stateFilter}
       order by o.created_at desc, o.id desc
       limit 200`,
      params
    )

    return rows.map((row) => ({
      id: row.id as string,
      publicId: row.public_id as string,
      status: row.status as string,
      confirmationState: row.confirmation_state as OrderConfirmationState,
      customerName: (row.customer_name as string | null) ?? null,
      customerEmail: row.customer_email as string,
      customerPhone: (row.customer_phone as string | null) ?? null,
      totalMinor: Number(row.total_minor ?? 0),
      currency: row.currency as string,
      createdAt: toIsoString(row.created_at),
      storeId: row.store_id as string,
      storeName: (row.store_name as string | null) ?? "",
    }))
  } catch {
    return []
  }
}

/**
 * Flags orders that look like duplicates of another order in the same store:
 * same normalized phone, within the store's configured window, and either the
 * same amount or a shared product. Stored in a plain object keyed by order id
 * so it serialises cleanly to Server Components.
 */
export async function getDuplicateFlagsForOrdersFromDb(
  client: QueryClient,
  workspaceId: string,
  orderIds: readonly string[]
): Promise<Record<string, DuplicateOrderFlag>> {
  if (orderIds.length === 0) {
    return {}
  }

  try {
    const rows = await query<RawRow>(
      client,
      `with targets as (
         select o.id, o.workspace_id, o.store_id,
                public.normalize_bd_phone(o.customer_phone) as phone_norm,
                o.created_at,
                coalesce(ss.duplicate_window_minutes, $2) as window_minutes
         from public.orders o
         left join public.store_settings ss
           on ss.store_id = o.store_id and ss.workspace_id = o.workspace_id
         where o.workspace_id = $1
           and o.id = any($3::uuid[])
       ),
       matches as (
         select t.id as order_id,
                o2.id as match_id,
                o2.created_at as match_created_at,
                (o2.total_minor = o.total_minor) as same_amount,
                exists (
                  select 1
                  from public.order_items i1
                  join public.order_items i2
                    on i2.workspace_id = i1.workspace_id
                   and i2.product_id = i1.product_id
                  where i1.order_id = t.id
                    and i2.order_id = o2.id
                    and i1.product_id is not null
                ) as same_product
         from targets t
         join public.orders o
           on o.id = t.id and o.workspace_id = t.workspace_id
         join public.orders o2
           on o2.workspace_id = t.workspace_id
          and o2.store_id = t.store_id
          and o2.id <> t.id
          and t.phone_norm is not null
          and public.normalize_bd_phone(o2.customer_phone) = t.phone_norm
          and o2.created_at >= t.created_at - make_interval(mins => t.window_minutes)
          and o2.created_at <= t.created_at + make_interval(mins => t.window_minutes)
       )
       select m.order_id::text as order_id,
              m.match_id::text as match_id,
              m.match_created_at,
              m.same_amount,
              m.same_product,
              t.window_minutes
       from matches m
       join targets t on t.id = m.order_id
       where m.same_amount or m.same_product
       order by m.match_created_at desc`,
      [workspaceId, DEFAULT_DUPLICATE_WINDOW_MINUTES, [...orderIds]]
    )

    const flags: Record<string, DuplicateOrderFlag> = {}

    for (const row of rows) {
      const orderId = row.order_id as string
      const existing = flags[orderId] ?? {
        orderId,
        reasons: [],
        matchingOrderIds: [],
        windowMinutes: Number(row.window_minutes ?? DEFAULT_DUPLICATE_WINDOW_MINUTES),
      }
      const reasons = new Set(existing.reasons)

      if (row.same_amount === true) {
        reasons.add("SAME_AMOUNT")
      }

      if (row.same_product === true) {
        reasons.add("SAME_PRODUCT")
      }

      existing.reasons = [...reasons]
      existing.matchingOrderIds.push(row.match_id as string)
      flags[orderId] = existing
    }

    return flags
  } catch {
    return {}
  }
}

export async function getDuplicateFlagForOrderFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string
): Promise<DuplicateOrderFlag | null> {
  const flags = await getDuplicateFlagsForOrdersFromDb(client, workspaceId, [orderId])

  return flags[orderId] ?? null
}

function mapPhoneHistoryOrderRow(row: RawRow): PhoneHistoryOrder {
  return {
    id: row.id as string,
    publicId: row.public_id as string,
    status: row.status as string,
    totalMinor: Number(row.total_minor ?? 0),
    paidAt: toIsoStringOrNull(row.paid_at),
    createdAt: toIsoString(row.created_at),
    storeId: row.store_id as string,
    storeName: (row.store_name as string | null) ?? "",
  }
}

export async function getPhoneHistoryFromDb(
  client: QueryClient,
  workspaceId: string,
  phone: string | null | undefined
): Promise<PhoneHistory> {
  const normalized = normalizeBdPhone(phone ?? "")

  if (!normalized) {
    return { phone: "", summary: { ...EMPTY_PHONE_HISTORY }, orders: [] }
  }

  try {
    const rows = await query<RawRow>(
      client,
      `select o.id::text as id, o.public_id, o.status::text as status,
              o.total_minor, o.paid_at, o.created_at,
              o.store_id::text as store_id, s.name as store_name
       from public.orders o
       left join public.stores s
         on s.id = o.store_id and s.workspace_id = o.workspace_id
       where o.workspace_id = $1
         and public.normalize_bd_phone(o.customer_phone) = $2
       order by o.created_at desc, o.id desc
       limit 200`,
      [workspaceId, normalized]
    )

    return buildPhoneHistory(normalized, rows.map(mapPhoneHistoryOrderRow))
  } catch {
    return { phone: normalized, summary: { ...EMPTY_PHONE_HISTORY }, orders: [] }
  }
}

export async function listCustomerPhoneHistoriesFromDb(
  client: QueryClient,
  workspaceId: string,
  phones: readonly (string | null | undefined)[]
): Promise<Record<string, PhoneHistorySummary>> {
  const normalized = [
    ...new Set(
      phones
        .map((phone) => normalizeBdPhone(phone ?? ""))
        .filter((phone): phone is string => phone !== null)
    ),
  ]

  if (normalized.length === 0) {
    return {}
  }

  try {
    const rows = await query<RawRow>(
      client,
      `select public.normalize_bd_phone(o.customer_phone) as phone,
              count(*)::int as total_orders,
              count(*) filter (where o.status = 'COMPLETED')::int as delivered,
              count(*) filter (where o.status = 'REFUNDED')::int as returned,
              coalesce(sum(o.total_minor) filter (
                where o.paid_at is not null
                  and o.status not in ('REFUNDED', 'REFUND_PENDING', 'CANCELLED', 'FAILED')
              ), 0)::bigint as total_spent_minor
       from public.orders o
       where o.workspace_id = $1
         and public.normalize_bd_phone(o.customer_phone) = any($2::text[])
       group by 1`,
      [workspaceId, normalized]
    )

    const result: Record<string, PhoneHistorySummary> = {}

    for (const row of rows) {
      result[row.phone as string] = {
        totalOrders: Number(row.total_orders ?? 0),
        deliveredCount: Number(row.delivered ?? 0),
        returnedCount: Number(row.returned ?? 0),
        totalSpentMinor: Number(row.total_spent_minor ?? 0),
      }
    }

    return result
  } catch {
    return {}
  }
}

export type StorePhoneRiskResult = {
  risk: RiskAssessment
  totalOrders: number
  returnedOrders: number
  duplicateFlags: number
  incompleteCount: number
  windowMinutes: number
}

const EMPTY_RISK_RESULT: StorePhoneRiskResult = {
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
  windowMinutes: DEFAULT_DUPLICATE_WINDOW_MINUTES,
}

/**
 * Risk assessment from this store's own order/incomplete history only. Orders
 * from another store (even in the same workspace) are deliberately excluded.
 */
export async function getStorePhoneRiskFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string,
  phone: string | null | undefined
): Promise<StorePhoneRiskResult> {
  const normalized = normalizeBdPhone(phone ?? "")

  if (!normalized) {
    return EMPTY_RISK_RESULT
  }

  try {
    const settings = await queryOne<RawRow>(
      client,
      `select coalesce(ss.duplicate_window_minutes, $3) as window_minutes,
              (select count(*)::int
                 from public.incomplete_orders io
                where io.workspace_id = $1
                  and io.store_id = $2
                  and io.phone = $4) as incomplete_count
       from (select 1) x
       left join public.store_settings ss
         on ss.workspace_id = $1 and ss.store_id = $2`,
      [workspaceId, storeId, DEFAULT_DUPLICATE_WINDOW_MINUTES, normalized]
    )

    const windowMinutes = Number(
      settings?.window_minutes ?? DEFAULT_DUPLICATE_WINDOW_MINUTES
    )
    const incompleteCount = Number(settings?.incomplete_count ?? 0)

    const rows = await query<RawRow>(
      client,
      `select o.id::text as id, o.status::text as status, o.total_minor,
              o.created_at,
              coalesce(
                array_agg(distinct oi.product_id::text)
                  filter (where oi.product_id is not null),
                array[]::text[]
              ) as product_ids
       from public.orders o
       left join public.order_items oi
         on oi.order_id = o.id and oi.workspace_id = o.workspace_id
       where o.workspace_id = $1
         and o.store_id = $2
         and public.normalize_bd_phone(o.customer_phone) = $3
       group by o.id, o.status, o.total_minor, o.created_at
       order by o.created_at desc`,
      [workspaceId, storeId, normalized]
    )

    const candidates: DuplicateCandidate[] = rows.map((row) => ({
      id: row.id as string,
      storeId,
      phone: normalized,
      totalMinor: Number(row.total_minor ?? 0),
      productIds: Array.isArray(row.product_ids)
        ? (row.product_ids as string[])
        : [],
      createdAt: toIsoString(row.created_at),
    }))

    const returnedOrders = rows.filter(
      (row) => (row.status as string) === "REFUNDED"
    ).length
    const duplicateFlags = candidates.filter(
      (candidate) =>
        findDuplicateMatches(
          candidate,
          candidates.filter((other) => other.id !== candidate.id),
          windowMinutes
        ).length > 0
    ).length

    const risk = computeRiskAssessment({
      totalOrders: candidates.length,
      returnedOrders,
      duplicateFlags,
      incompleteCount,
    })

    return {
      risk,
      totalOrders: candidates.length,
      returnedOrders,
      duplicateFlags,
      incompleteCount,
      windowMinutes,
    }
  } catch {
    return EMPTY_RISK_RESULT
  }
}

export async function listLowStockAlertsFromDb(
  client: QueryClient,
  workspaceId: string,
  options: { activeOnly?: boolean } = {}
): Promise<LowStockAlert[]> {
  try {
    const rows = await query<RawRow>(
      client,
      `select a.id::text as id, a.workspace_id::text as workspace_id,
              a.store_id::text as store_id, s.name as store_name,
              a.product_id::text as product_id, p.title as product_title,
              p.availability::text as product_availability,
              a.stock_quantity, a.threshold, a.status::text as status,
              a.triggered_at, a.last_triggered_at, a.resolved_at
       from public.low_stock_alerts a
       join public.stores s
         on s.id = a.store_id and s.workspace_id = a.workspace_id
       join public.products p
         on p.id = a.product_id and p.workspace_id = a.workspace_id
       where a.workspace_id = $1
         and (not $2::boolean or a.status = 'ACTIVE')
       order by
         case when a.status = 'ACTIVE' then 0 else 1 end,
         a.last_triggered_at desc,
         a.id desc
       limit 200`,
      [workspaceId, options.activeOnly === true]
    )

    return rows.map(mapLowStockAlertRow)
  } catch {
    return []
  }
}

export async function countActiveLowStockAlertsFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<number> {
  try {
    const row = await queryOne<{ count: number }>(
      client,
      `select count(*)::int as count
       from public.low_stock_alerts
       where workspace_id = $1 and status = 'ACTIVE'`,
      [workspaceId]
    )

    return Number(row?.count ?? 0)
  } catch {
    return 0
  }
}

export async function listBlockedPhonesFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string
): Promise<BlockedPhone[]> {
  try {
    const rows = await query<RawRow>(
      client,
      `select id::text as id, workspace_id::text as workspace_id,
              store_id::text as store_id, phone, reason,
              created_by::text as created_by, created_at
       from public.store_blocked_phones
       where workspace_id = $1 and store_id = $2
       order by created_at desc, id desc`,
      [workspaceId, storeId]
    )

    return rows.map(mapBlockedPhoneRow)
  } catch {
    return []
  }
}

export async function addBlockedPhoneFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    phone: string
    reason: string | null
    createdBy: string
  }
): Promise<OrderOpsMutationResult> {
  try {
    const row = await queryOne<{ id: string }>(
      client,
      `insert into public.store_blocked_phones (
         workspace_id, store_id, phone, reason, created_by
       )
       values ($1, $2, $3, $4, $5)
       returning id::text as id`,
      [
        input.workspaceId,
        input.storeId,
        input.phone,
        input.reason,
        input.createdBy,
      ]
    )

    if (!row) {
      return { ok: false, message: "No blocked phone was created" }
    }

    return { ok: true, id: row.id }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export async function removeBlockedPhoneFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string,
  blockedPhoneId: string
): Promise<OrderOpsMutationResult> {
  try {
    const row = await queryOne<{ id: string }>(
      client,
      `delete from public.store_blocked_phones
       where workspace_id = $1 and store_id = $2 and id = $3
       returning id::text as id`,
      [workspaceId, storeId, blockedPhoneId]
    )

    if (!row) {
      return { ok: false, code: "P4040", message: "Blocked phone not found" }
    }

    return { ok: true, id: row.id }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export async function isPhoneBlockedFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string,
  phone: string | null | undefined
): Promise<boolean> {
  const normalized = normalisePhone(phone)

  if (!normalized) {
    return false
  }

  try {
    const row = await queryOne<{ blocked: boolean }>(
      client,
      `select exists (
         select 1 from public.store_blocked_phones
         where workspace_id = $1 and store_id = $2 and phone = $3
       ) as blocked`,
      [workspaceId, storeId, normalized]
    )

    return row?.blocked === true
  } catch {
    return false
  }
}

function normalisePhone(value: string | null | undefined): string | null {
  return normalizeDuplicatePhone(value)
}

export async function getOrderForPrintFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string
): Promise<PrintOrderData | null> {
  try {
    const orderRow = await queryOne<RawRow>(
      client,
      `select id::text as id, store_id::text as store_id, public_id,
              status::text as status, confirmation_state::text as confirmation_state,
              currency, subtotal_minor, discount_minor, coupon_code,
              total_minor, paid_at, created_at,
              customer_name, customer_phone, customer_email, customer_notes
       from public.orders
       where workspace_id = $1 and id = $2`,
      [workspaceId, orderId]
    )

    if (!orderRow) {
      return null
    }

    const itemRows = await query<RawRow>(
      client,
      `select id::text as id, title, variant_label, quantity,
              unit_price_minor, line_total_minor, currency
       from public.order_items
       where workspace_id = $1 and order_id = $2
       order by created_at asc, id asc`,
      [workspaceId, orderId]
    )

    const storeRow = await queryOne<RawRow>(
      client,
      `select s.id::text as id, s.name, s.subdomain,
              ss.contact_email, ss.support_url, ss.branding
       from public.stores s
       left join public.store_settings ss
         on ss.store_id = s.id and ss.workspace_id = s.workspace_id
       where s.workspace_id = $1 and s.id = $2`,
      [workspaceId, orderRow.store_id]
    )

    if (!storeRow) {
      return null
    }

    return {
      order: {
        id: orderRow.id as string,
        storeId: orderRow.store_id as string,
        publicId: orderRow.public_id as string,
        status: orderRow.status as string,
        confirmationState:
          (orderRow.confirmation_state as OrderConfirmationState) ??
          "PENDING_CALL",
        currency: orderRow.currency as string,
        subtotalMinor: Number(orderRow.subtotal_minor ?? 0),
        discountMinor: Number(orderRow.discount_minor ?? 0),
        couponCode: (orderRow.coupon_code as string | null) ?? null,
        totalMinor: Number(orderRow.total_minor ?? 0),
        paidAt: toIsoStringOrNull(orderRow.paid_at),
        createdAt: toIsoString(orderRow.created_at),
        customerName: (orderRow.customer_name as string | null) ?? null,
        customerPhone: (orderRow.customer_phone as string | null) ?? null,
        customerEmail: orderRow.customer_email as string,
        customerNotes: (orderRow.customer_notes as string | null) ?? null,
      },
      items: itemRows.map((row) => ({
        id: row.id as string,
        title: row.title as string,
        variantLabel: (row.variant_label as string | null) ?? null,
        quantity: Number(row.quantity ?? 0),
        unitPriceMinor: Number(row.unit_price_minor ?? 0),
        lineTotalMinor: Number(row.line_total_minor ?? 0),
        currency: row.currency as string,
      })),
      store: {
        id: storeRow.id as string,
        name: storeRow.name as string,
        subdomain: storeRow.subdomain as string,
        contactEmail: (storeRow.contact_email as string | null) ?? null,
        supportUrl: (storeRow.support_url as string | null) ?? null,
        branding: storeRow.branding ?? {},
      },
    }
  } catch {
    return null
  }
}
