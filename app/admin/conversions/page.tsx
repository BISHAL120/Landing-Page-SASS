import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { ConversionRetry } from "@/components/admin/conversion-retry"
import { Badge } from "@/components/ui/badge"
import { listConversionDeliveries } from "@/lib/conversions/admin-queries"
import { formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * Conversion delivery health (requirements 18.4 and 19.3).
 *
 * A conversion is only valuable if it reaches the provider, and a delivery that
 * exhausted its attempts is invisible to the merchant's ad reporting. This is
 * where that shows up and where an operator puts one back in the queue.
 *
 * The merchant's token is never shown, and cannot be: no client role holds that
 * column. What is shown is the outcome, which is what triage needs.
 */

const FILTERS = [
  { value: "", label: "All" },
  { value: "FAILED", label: "Dead letter" },
  { value: "PENDING", label: "Queued" },
  { value: "DELIVERED", label: "Delivered" },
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
  const active = isFilter(status) ? status : ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { deliveries, total, summary } = await listConversionDeliveries({
    status: active || undefined,
    offset: pageOffset,
  })

  const counters = [
    { label: "Queued", value: summary.pending },
    { label: "Dead letter", value: summary.failed },
    { label: "Delivered", value: summary.delivered },
  ]

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Conversions
        </h1>
        <p className="mt-1 text-sm text-white/50">
          Server-side conversion deliveries to the ad providers.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {counters.map((counter) => (
          <div
            key={counter.label}
            className="rounded-xl border border-white/10 bg-[#121212] p-4"
          >
            <p className="text-sm text-white/50">{counter.label}</p>
            <p
              className={cn(
                "mt-2 text-2xl font-semibold",
                counter.label === "Dead letter" && counter.value > 0
                  ? "text-red-300"
                  : "text-white"
              )}
            >
              {formatNumber(counter.value)}
            </p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((filter) => (
          <Link
            key={filter.value || "all"}
            href={
              filter.value
                ? `/admin/conversions?status=${filter.value}`
                : "/admin/conversions"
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

      {deliveries.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            Nothing here
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {active
              ? "No delivery has that status."
              : "No store has sent a conversion yet."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {deliveries.map((delivery) => (
            <li
              key={delivery.id}
              className="flex flex-wrap items-start justify-between gap-4 px-4 py-4"
            >
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/admin/stores/${delivery.storeId}`}
                    className="truncate text-sm text-white/85 transition-colors hover:text-[#FF5C00]"
                  >
                    {delivery.storeName}
                  </Link>
                  <span className="font-mono text-xs text-white/45">
                    {delivery.provider}
                  </span>
                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      delivery.status === "DELIVERED"
                        ? "text-emerald-400"
                        : delivery.status === "FAILED"
                          ? "text-red-300"
                          : "text-amber-300"
                    )}
                  >
                    {delivery.status}
                  </Badge>
                </p>

                <p className="mt-1 text-xs text-white/45">
                  {delivery.workspaceName ?? "unknown workspace"} ·{" "}
                  {formatNumber(delivery.attempts)}{" "}
                  {delivery.attempts === 1 ? "attempt" : "attempts"} ·{" "}
                  {formatDate(delivery.createdAt)}
                </p>

                {delivery.lastError && (
                  <p className="mt-1 max-w-xl text-xs text-red-300/80">
                    {delivery.lastError}
                  </p>
                )}
              </div>

              <ConversionRetry
                deliveryId={delivery.id}
                status={delivery.status}
              />
            </li>
          ))}
        </ul>
      )}

      <AdminPager
        base="/admin/conversions"
        params={{ status: active || undefined }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
