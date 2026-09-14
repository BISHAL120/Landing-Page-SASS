import { createClient } from "../supabase/server"
import type { AlertSeverity } from "./alerts"
import { createLogger } from "./log"

/**
 * The operator's read of the alert ledger.
 *
 * Separate from `alerts.ts` on purpose: this is the only part that needs the
 * request-scoped Supabase client (and therefore `next/headers`), and keeping it
 * out of the evaluation module means the evaluation can be imported and tested
 * without a Next runtime.
 *
 * Reads as the caller, so the platform-admin policy is what returns rows.
 */

export type PlatformAlert = {
  id: string
  component: string
  severity: AlertSeverity
  status: "OPEN" | "RESOLVED"
  detail: string
  openedAt: string
  lastSeenAt: string
  resolvedAt: string | null
  acknowledgedAt: string | null
}

const PAGE_SIZE = 25

const log = createLogger({ component: "observability.alert-queries" })

export async function listPlatformAlerts({
  status,
  offset = 0,
}: {
  status?: "OPEN" | "RESOLVED"
  offset?: number
}): Promise<{ alerts: PlatformAlert[]; total: number }> {
  const supabase = await createClient()

  let query = supabase
    .from("platform_alerts")
    .select(
      "id, component, severity, status, detail, opened_at, last_seen_at, resolved_at, acknowledged_at",
      { count: "exact" }
    )
    .order("opened_at", { ascending: false })
    .range(offset, offset + PAGE_SIZE - 1)

  if (status) {
    query = query.eq("status", status)
  }

  const { data, count, error } = await query

  if (error) {
    log.failure("could not read the alert ledger", error)
    return { alerts: [], total: 0 }
  }

  return {
    alerts: (data ?? []).map((row) => ({
      id: row.id,
      component: row.component,
      severity: row.severity as AlertSeverity,
      status: row.status as "OPEN" | "RESOLVED",
      detail: row.detail,
      openedAt: row.opened_at,
      lastSeenAt: row.last_seen_at,
      resolvedAt: row.resolved_at,
      acknowledgedAt: row.acknowledged_at,
    })),
    total: count ?? 0,
  }
}
