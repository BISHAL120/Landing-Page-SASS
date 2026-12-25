import { query, queryOne, type QueryClient } from "@/lib/db/query"
import { toIsoString, toIsoStringOrNull, toNumberOrNull } from "@/lib/db/values"

import type { AlertSeverity } from "./alerts"
import { createLogger } from "./log"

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

type AlertRow = {
  id: string
  component: string
  severity: string
  status: string
  detail: string
  opened_at: unknown
  last_seen_at: unknown
  resolved_at: unknown
  acknowledged_at: unknown
}

export async function listPlatformAlertsFromDb(
  client: QueryClient,
  input: { status?: "OPEN" | "RESOLVED"; offset?: number }
): Promise<{ alerts: PlatformAlert[]; total: number }> {
  try {
    const offset = input.offset ?? 0
    const status = input.status ?? null

    const rows = await query<AlertRow>(
      client,
      `select id, component, severity, status, detail,
              opened_at, last_seen_at, resolved_at, acknowledged_at
       from public.platform_alerts
       where ($1::text is null or status = $1)
       order by opened_at desc
       limit $2 offset $3`,
      [status, PAGE_SIZE, offset]
    )

    const totalRow = await queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.platform_alerts
       where ($1::text is null or status = $1)`,
      [status]
    )

    return {
      alerts: rows.map((row) => ({
        id: row.id,
        component: row.component,
        severity: row.severity as AlertSeverity,
        status: row.status as "OPEN" | "RESOLVED",
        detail: row.detail,
        openedAt: toIsoString(row.opened_at),
        lastSeenAt: toIsoString(row.last_seen_at),
        resolvedAt: toIsoStringOrNull(row.resolved_at),
        acknowledgedAt: toIsoStringOrNull(row.acknowledged_at),
      })),
      total: toNumberOrNull(totalRow?.c) ?? 0,
    }
  } catch (error) {
    log.failure("could not read the alert ledger", error)
    return { alerts: [], total: 0 }
  }
}
