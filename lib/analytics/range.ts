/**
 * The reporting window.
 *
 * Kept separate from `queries.ts` so it can be imported without dragging in a
 * database client: this is arithmetic over dates, and it is the part most worth
 * testing directly.
 */

/** Days of history the aggregates are kept for, and therefore the widest range. */
export const AGGREGATE_RETENTION_DAYS = 365

/** Days of raw events kept, which is what the traffic breakdown is limited to. */
export const RAW_RETENTION_DAYS = 30

export const ANALYTICS_RANGES = [7, 30, 90] as const
export type AnalyticsRangeDays = (typeof ANALYTICS_RANGES)[number]

export function isAnalyticsRange(value: unknown): value is AnalyticsRangeDays {
  return (
    typeof value === "number" &&
    (ANALYTICS_RANGES as readonly number[]).includes(value)
  )
}

/**
 * The window to read, clamped to what is actually retained.
 *
 * Clamped here rather than trusted from the query string: the aggregates cover
 * 12 months, and a request for more would silently return a shorter window that
 * looks complete. UTC, to match `reporting_day` - a range that started at local
 * midnight would straddle two reporting days at the edge.
 */
export function analyticsWindow(days: number): { from: string; to: string } {
  const requested = Number.isFinite(days) ? Math.trunc(days) : 0
  const effective = Math.min(
    Math.max(requested > 0 ? requested : 30, 1),
    AGGREGATE_RETENTION_DAYS
  )

  const today = new Date()
  const to = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  )
  const from = new Date(to)
  from.setUTCDate(from.getUTCDate() - (effective - 1))

  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) }
}
