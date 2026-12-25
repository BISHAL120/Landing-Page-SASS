import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import { formatDateTime, formatNumber } from "@/lib/format"
import { listLowStockAlerts } from "@/lib/orderops/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { cn } from "@/lib/utils"

const Page = async ({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>
  searchParams: Promise<{ show?: string }>
}) => {
  const { workspaceSlug } = await params
  const { show } = await searchParams
  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "order.view"
  )

  const includeResolved = show === "all"
  const alerts = await listLowStockAlerts(workspace.id, {
    activeOnly: !includeResolved,
  })
  const activeCount = alerts.filter((alert) => alert.status === "ACTIVE").length

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Low stock alerts
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-white/50">
            In-app alerts when an inventory-tracked product reaches or falls
            below its low-stock threshold. Alerts resolve automatically when
            stock rises above the threshold.
          </p>
        </div>

        <Link
          href={`/dashboard/${workspaceSlug}/low-stock${includeResolved ? "" : "?show=all"}`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          {includeResolved ? "Show active only" : "Show resolved too"}
        </Link>
      </div>

      <p className="text-xs text-white/40">
        {formatNumber(activeCount)} active{" "}
        {activeCount === 1 ? "alert" : "alerts"}
        {includeResolved ? ` · ${alerts.length} total` : ""}
      </p>

      {alerts.length === 0 ? (
        <p className="rounded-xl border border-dashed border-white/15 px-6 py-12 text-center text-sm text-white/45">
          {includeResolved
            ? "No low-stock alerts have been raised yet."
            : "Everything is above its low-stock threshold."}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {alerts.map((alert) => (
            <li
              key={alert.id}
              className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="truncate text-sm font-medium text-white/90">
                    {alert.productTitle}
                  </p>
                  <Badge
                    variant="outline"
                    className={cn(
                      "border",
                      alert.status === "ACTIVE"
                        ? "border-red-500/40 text-red-300"
                        : "border-white/20 text-white/50"
                    )}
                  >
                    {alert.status === "ACTIVE" ? "Active" : "Resolved"}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-white/45">
                  {alert.storeName} · Stock {alert.stockQuantity} / threshold{" "}
                  {alert.threshold} · triggered{" "}
                  {formatDateTime(alert.triggeredAt)}
                  {alert.status === "RESOLVED" && alert.resolvedAt
                    ? ` · resolved ${formatDateTime(alert.resolvedAt)}`
                    : ""}
                </p>
              </div>

              <Link
                href={`/dashboard/${workspaceSlug}/stores/${alert.storeId}/product`}
                className="shrink-0 rounded-lg border border-white/15 px-3 py-1.5 text-xs text-white/80 transition-colors hover:bg-white/5 hover:text-white"
              >
                Open product
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default Page
