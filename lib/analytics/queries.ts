import { getCurrentUser } from "@/lib/auth/session"
import { withTenantTransaction } from "@/lib/db/tenant"

import {
  getAnalyticsSummaryFromDb,
  getTrafficBreakdownFromDb,
  type AnalyticsResult,
  type AnalyticsSummary,
  type TrafficBreakdown,
} from "./repository"

export {
  AGGREGATE_RETENTION_DAYS,
  ANALYTICS_RANGES,
  analyticsWindow,
  isAnalyticsRange,
  RAW_RETENTION_DAYS,
  type AnalyticsRangeDays,
} from "./range"

export type {
  AnalyticsDay,
  AnalyticsResult,
  AnalyticsSummary,
  AnalyticsTotals,
  TrafficBreakdown,
} from "./repository"

export async function getAnalyticsSummary(input: {
  workspaceId: string
  storeId: string | null
  from: string
  to: string
}): Promise<AnalyticsResult<AnalyticsSummary>> {
  const user = await getCurrentUser()

  if (!user) {
    return { ok: false, error: "Not authenticated." }
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId: input.workspaceId, actor: "user" },
      (client) => getAnalyticsSummaryFromDb(client, input)
    )
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function getTrafficBreakdown(input: {
  workspaceId: string
  storeId: string
  from: string
  to: string
}): Promise<AnalyticsResult<TrafficBreakdown>> {
  const user = await getCurrentUser()

  if (!user) {
    return { ok: false, error: "Not authenticated." }
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId: input.workspaceId, actor: "user" },
      (client) => getTrafficBreakdownFromDb(client, input)
    )
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
