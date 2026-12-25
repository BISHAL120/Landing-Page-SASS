import {
  query,
  rpcOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import { toIsoString, toNumberOrNull } from "@/lib/db/values"

export type AnalyticsDay = {
  day: string
  pageViews: number
  visitors: number
  productViews: number
  checkoutStarts: number
  paidOrders: number
  refundedOrders: number
  revenueByCurrency: Record<string, number>
}

export type AnalyticsTotals = {
  pageViews: number
  visitors: number
  productViews: number
  checkoutStarts: number
  paidOrders: number
  refundedOrders: number
  revenueByCurrency: Record<string, number>
}

export type AnalyticsSummary = {
  from: string
  to: string
  days: AnalyticsDay[]
  totals: AnalyticsTotals
}

export type TrafficBreakdown = {
  from: string
  to: string
  byReferrer: Record<string, number>
  byDevice: Record<string, number>
  byCountry: Record<string, number>
}

export type AnalyticsResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string }

type DailyRow = {
  day: unknown
  page_views: unknown
  visitors: unknown
  product_views?: unknown
  checkout_starts: unknown
  paid_orders: unknown
  refunded_orders: unknown
  revenue_by_currency: unknown
}

function revenueMap(value: unknown): Record<string, number> {
  let parsed = value

  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown
    } catch {
      return {}
    }
  }

  if (typeof parsed !== "object" || parsed === null) {
    return {}
  }

  const entries = Object.entries(parsed as Record<string, unknown>)
    .filter(([, amount]) => typeof amount === "number" || typeof amount === "string")
    .map(([currency, amount]) => [currency, Number(amount)] as const)
    .filter(([, amount]) => Number.isFinite(amount))

  return Object.fromEntries(entries)
}

function sumRevenue(days: AnalyticsDay[]): Record<string, number> {
  const totals: Record<string, number> = {}

  for (const day of days) {
    for (const [currency, amount] of Object.entries(day.revenueByCurrency)) {
      totals[currency] = (totals[currency] ?? 0) + amount
    }
  }

  return totals
}

function dayOf(value: unknown): string {
  if (typeof value === "string") {
    return value.slice(0, 10)
  }

  return toIsoString(value).slice(0, 10)
}

function normalizeRows(rows: DailyRow[]): DailyRow[] {
  return rows.map((row) => ({
    ...row,
    day: dayOf(row.day),
  }))
}

function padDays(rows: DailyRow[], from: string, to: string): AnalyticsDay[] {
  const byDay = new Map(rows.map((row) => [dayOf(row.day), row]))
  const days: AnalyticsDay[] = []
  const cursor = new Date(`${from}T00:00:00Z`)
  const end = new Date(`${to}T00:00:00Z`)

  while (cursor <= end) {
    const day = cursor.toISOString().slice(0, 10)
    const row = byDay.get(day)

    days.push({
      day,
      pageViews: toNumberOrNull(row?.page_views) ?? 0,
      visitors: toNumberOrNull(row?.visitors) ?? 0,
      productViews: toNumberOrNull(row?.product_views) ?? 0,
      checkoutStarts: toNumberOrNull(row?.checkout_starts) ?? 0,
      paidOrders: toNumberOrNull(row?.paid_orders) ?? 0,
      refundedOrders: toNumberOrNull(row?.refunded_orders) ?? 0,
      revenueByCurrency: revenueMap(row?.revenue_by_currency),
    })

    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }

  return days
}

function summarise(days: AnalyticsDay[], from: string, to: string): AnalyticsSummary {
  return {
    from,
    to,
    days,
    totals: {
      pageViews: days.reduce((sum, day) => sum + day.pageViews, 0),
      visitors: days.reduce((sum, day) => sum + day.visitors, 0),
      productViews: days.reduce((sum, day) => sum + day.productViews, 0),
      checkoutStarts: days.reduce((sum, day) => sum + day.checkoutStarts, 0),
      paidOrders: days.reduce((sum, day) => sum + day.paidOrders, 0),
      refundedOrders: days.reduce((sum, day) => sum + day.refundedOrders, 0),
      revenueByCurrency: sumRevenue(days),
    },
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const DAILY_COLUMNS = `day, page_views, visitors, product_views, add_to_cart,
                      checkout_starts, paid_orders, refunded_orders, revenue_by_currency`

export async function getAnalyticsSummaryFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string | null
    from: string
    to: string
  }
): Promise<AnalyticsResult<AnalyticsSummary>> {
  try {
    const rows = input.storeId
      ? await query<DailyRow>(
          client,
          `select ${DAILY_COLUMNS}
           from public.report_store_daily
           where workspace_id = $1 and store_id = $2
             and day >= $3 and day <= $4
           order by day asc`,
          [input.workspaceId, input.storeId, input.from, input.to]
        )
      : await query<DailyRow>(
          client,
          `select ${DAILY_COLUMNS}
           from public.report_workspace_daily
           where workspace_id = $1
             and day >= $2 and day <= $3
           order by day asc`,
          [input.workspaceId, input.from, input.to]
        )

    return {
      ok: true,
      data: summarise(padDays(normalizeRows(rows), input.from, input.to), input.from, input.to),
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

export async function getTrafficBreakdownFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    from: string
    to: string
  }
): Promise<AnalyticsResult<TrafficBreakdown>> {
  try {
    const row = await rpcOne<{
      by_referrer: unknown
      by_device: unknown
      by_country: unknown
      window_from: unknown
      window_to: unknown
    }>(client, "get_store_traffic", [
      input.workspaceId,
      input.storeId,
      input.from,
      input.to,
    ])

    if (!row) {
      return { ok: false, error: "no rows" }
    }

    const map = (value: unknown): Record<string, number> =>
      Object.fromEntries(
        Object.entries(revenueMap(value)).map(([key, total]) => [key, total])
      )

    return {
      ok: true,
      data: {
        from: dayOf(row.window_from),
        to: dayOf(row.window_to),
        byReferrer: map(row.by_referrer),
        byDevice: map(row.by_device),
        byCountry: map(row.by_country),
      },
    }
  } catch (error) {
    const message = errorMessage(error)
    const notEntitled = message.includes("not included in this plan")

    return {
      ok: false,
      error: notEntitled ? "ADVANCED_NOT_INCLUDED" : message,
    }
  }
}

export async function consumeAnalyticsRateLimitFromDb(
  client: QueryClient,
  input: { key: string; limit: number; windowSeconds: number }
): Promise<boolean> {
  const allowed = await rpcScalar<boolean>(client, "consume_auth_attempt", [
    input.key,
    input.limit,
    input.windowSeconds,
  ])

  return allowed === true
}

export async function recordStorefrontEventsFromDb(
  client: QueryClient,
  input: {
    hostname: string
    events: unknown[]
    context: Record<string, unknown>
  }
): Promise<number> {
  // `events` must travel as JSON text: node-postgres encodes a JS array as a
  // Postgres array literal, which the jsonb parameter rejects.
  const accepted = await rpcScalar<number | string | null>(
    client,
    "record_storefront_events",
    [input.hostname, JSON.stringify(input.events), input.context]
  )

  return toNumberOrNull(accepted) ?? 0
}
