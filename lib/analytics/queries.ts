import { createClient } from "@/lib/supabase/server"

export {
  AGGREGATE_RETENTION_DAYS,
  ANALYTICS_RANGES,
  analyticsWindow,
  isAnalyticsRange,
  RAW_RETENTION_DAYS,
  type AnalyticsRangeDays,
} from "./range"

/**
 * Reads for the merchant analytics page.
 *
 * Every function returns a result rather than a value: a failed read has to be
 * distinguishable from a real zero. A dashboard that renders "0 views" because a
 * query broke is telling a merchant something false about their business, and
 * nothing downstream can tell the difference - so the failure is carried up and
 * the page says it could not be read.
 */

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
  day: string
  page_views: number
  visitors: number
  product_views?: number
  checkout_starts: number
  paid_orders: number
  refunded_orders: number
  revenue_by_currency: unknown
}

/** jsonb comes back as `unknown`; read it as a number map without trusting it. */
function revenueMap(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null) {
    return {}
  }

  const entries = Object.entries(value as Record<string, unknown>)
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

/**
 * Every day in the window, including days with no rows.
 *
 * A chart drawn only from the days that exist silently closes the gap where a
 * store had no traffic, which makes a quiet week look like a busy one.
 */
function padDays(rows: DailyRow[], from: string, to: string): AnalyticsDay[] {
  const byDay = new Map(rows.map((row) => [row.day, row]))
  const days: AnalyticsDay[] = []
  const cursor = new Date(`${from}T00:00:00Z`)
  const end = new Date(`${to}T00:00:00Z`)

  while (cursor <= end) {
    const day = cursor.toISOString().slice(0, 10)
    const row = byDay.get(day)

    days.push({
      day,
      pageViews: row?.page_views ?? 0,
      visitors: row?.visitors ?? 0,
      productViews: row?.product_views ?? 0,
      checkoutStarts: row?.checkout_starts ?? 0,
      paidOrders: row?.paid_orders ?? 0,
      refundedOrders: row?.refunded_orders ?? 0,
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

/**
 * One store's days, or every store the workspace owns when `storeId` is null.
 *
 * Reads with the caller's own session, so the row-level policy decides what is
 * visible: a workspace member sees their workspace, and a member of some other
 * workspace sees nothing at all.
 */
export async function getAnalyticsSummary({
  workspaceId,
  storeId,
  from,
  to,
}: {
  workspaceId: string
  storeId: string | null
  from: string
  to: string
}): Promise<AnalyticsResult<AnalyticsSummary>> {
  const supabase = await createClient()

  if (storeId) {
    const { data, error } = await supabase
      .from("report_store_daily")
      .select(
        "day, page_views, visitors, product_views, add_to_cart, checkout_starts, paid_orders, refunded_orders, revenue_by_currency"
      )
      .eq("workspace_id", workspaceId)
      .eq("store_id", storeId)
      .gte("day", from)
      .lte("day", to)
      .order("day", { ascending: true })

    if (error) {
      return { ok: false, error: error.message }
    }

    const rows = (data ?? []) as DailyRow[]

    return { ok: true, data: summarise(padDays(rows, from, to), from, to) }
  }

  const { data, error } = await supabase
    .from("report_workspace_daily")
    .select(
      "day, page_views, visitors, product_views, add_to_cart, checkout_starts, paid_orders, refunded_orders, revenue_by_currency"
    )
    .eq("workspace_id", workspaceId)
    .gte("day", from)
    .lte("day", to)
    .order("day", { ascending: true })

  if (error) {
    return { ok: false, error: error.message }
  }

  return { ok: true, data: summarise(padDays((data ?? []) as DailyRow[], from, to), from, to) }
}

/**
 * Where the visitors came from.
 *
 * Goes through a function rather than the table because `storefront_events` is
 * closed to clients - it holds the visitor keys, and a key that reaches a
 * browser can be joined back to something. The function aggregates in the
 * database and checks the advanced entitlement itself.
 */
export async function getTrafficBreakdown({
  workspaceId,
  storeId,
  from,
  to,
}: {
  workspaceId: string
  storeId: string
  from: string
  to: string
}): Promise<AnalyticsResult<TrafficBreakdown>> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("get_store_traffic", {
    target_workspace_id: workspaceId,
    target_store_id: storeId,
    p_from: from,
    p_to: to,
  })

  if (error) {
    // Both "not entitled" and "the read failed" land here, and they are
    // reported as different things: the first is a plan, the second is a fault.
    const notEntitled = error.message.includes("not included in this plan")

    return {
      ok: false,
      error: notEntitled ? "ADVANCED_NOT_INCLUDED" : error.message,
    }
  }

  const row = (data ?? [])[0]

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
      from: row.window_from,
      to: row.window_to,
      byReferrer: map(row.by_referrer),
      byDevice: map(row.by_device),
      byCountry: map(row.by_country),
    },
  }
}
