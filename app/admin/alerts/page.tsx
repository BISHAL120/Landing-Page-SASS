import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { AlertAcknowledge } from "@/components/admin/alert-acknowledge"
import { Badge } from "@/components/ui/badge"
import { listPlatformAlerts } from "@/lib/observability/alert-queries"
import { formatDateTime, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * The alert ledger (requirement 28).
 *
 * One row per time a component entered a bad state, so what is open now and what
 * has happened before are both readable. The health check decides the state; this
 * is the history and the place to acknowledge.
 *
 * Ordered by when they opened, newest first, and defaulted to OPEN - the useful
 * view is what is wrong now.
 */

const FILTERS = [
  { value: "OPEN", label: "Open" },
  { value: "RESOLVED", label: "Resolved" },
  { value: "ALL", label: "All" },
] as const

function isFilter(value: unknown): value is (typeof FILTERS)[number]["value"] {
  return typeof value === "string" && FILTERS.some((entry) => entry.value === value)
}

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; offset?: string }>
}) => {
  const { status, offset } = await searchParams
  const active = isFilter(status) ? status : "OPEN"
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { alerts, total } = await listPlatformAlerts({
    status: active === "ALL" ? undefined : active,
    offset: pageOffset,
  })

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Alerts
        </h1>
        <p className="mt-1 text-sm text-white/50">
          {total === 0
            ? "Nothing matches."
            : `${formatNumber(total)} ${total === 1 ? "alert" : "alerts"}.`}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((filter) => (
          <Link
            key={filter.value}
            href={
              filter.value === "OPEN"
                ? "/admin/alerts"
                : `/admin/alerts?status=${filter.value}`
            }
            aria-current={active === filter.value ? "true" : undefined}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
              active === filter.value
                ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                : "border-white/10 text-white/50 hover:bg-white/5 hover:text-white"
            )}
          >
            {filter.label}
          </Link>
        ))}
      </div>

      {alerts.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            {active === "OPEN" ? "Nothing is wrong" : "Nothing here"}
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {active === "OPEN"
              ? "No component is alerting. This is the state you want."
              : "No alert has that status."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {alerts.map((alert) => (
            <li
              key={alert.id}
              className="flex flex-wrap items-start justify-between gap-4 px-4 py-4"
            >
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm text-white/85">
                    {alert.component}
                  </span>
                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      alert.severity === "PAGE" ? "text-red-300" : "text-amber-300"
                    )}
                  >
                    {alert.severity}
                  </Badge>
                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      alert.status === "OPEN" ? "text-amber-300" : "text-emerald-400"
                    )}
                  >
                    {alert.status}
                  </Badge>
                </p>

                <p className="mt-1 max-w-2xl text-xs text-white/60">
                  {alert.detail}
                </p>

                <p className="mt-1 text-xs text-white/40">
                  opened {formatDateTime(alert.openedAt)}
                  {alert.status === "OPEN"
                    ? ` · last seen ${formatDateTime(alert.lastSeenAt)}`
                    : alert.resolvedAt
                      ? ` · resolved ${formatDateTime(alert.resolvedAt)}`
                      : ""}
                </p>
              </div>

              {alert.status === "OPEN" && (
                <AlertAcknowledge
                  alertId={alert.id}
                  acknowledged={alert.acknowledgedAt !== null}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      <AdminPager
        base="/admin/alerts"
        params={{ status: active === "OPEN" ? undefined : active }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
