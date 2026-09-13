import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { Badge } from "@/components/ui/badge"
import { ADMIN_SUBSCRIPTION_STATUSES, listSubscriptions } from "@/lib/admin/queries"
import { formatDate, formatNumber, isPast } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * Every subscription, soonest to lapse first.
 *
 * Ordered by `current_period_end`, not recency: the row worth looking at is the
 * plan about to expire, and the operator takes a payment by hand from its detail
 * page.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; offset?: string }>
}) => {
  const { status, offset } = await searchParams
  const known = (ADMIN_SUBSCRIPTION_STATUSES as readonly string[]).includes(
    status ?? ""
  )
  const active = known ? (status ?? "") : ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { subscriptions, total } = await listSubscriptions({
    status: active,
    offset: pageOffset,
  })

  const statusHref = (value: string) =>
    value ? `/admin/subscriptions?status=${value}` : "/admin/subscriptions"

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Subscriptions
        </h1>
        <p className="mt-1 text-sm text-white/50">
          {total === 0
            ? "Nothing matches."
            : `${formatNumber(total)} ${total === 1 ? "subscription" : "subscriptions"}, soonest to lapse first.`}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {["", ...ADMIN_SUBSCRIPTION_STATUSES].map((value) => (
          <Link
            key={value || "all"}
            href={statusHref(value)}
            aria-current={active === value ? "true" : undefined}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
              active === value
                ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                : "border-white/10 text-white/50 hover:bg-white/5 hover:text-white"
            )}
          >
            {value || "All"}
          </Link>
        ))}
      </div>

      {subscriptions.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            No subscriptions
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {active
              ? "Nothing has that status."
              : "No workspace has a subscription yet."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {subscriptions.map((subscription) => {
            const lapsed = isPast(subscription.currentPeriodEnd)

            return (
              <li key={subscription.id}>
                <Link
                  href={`/admin/subscriptions/${subscription.id}`}
                  className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.03]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">
                      {subscription.workspaceName}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-white/40">
                      {subscription.planName ?? "No plan"} ·{" "}
                      {subscription.billingInterval.toLowerCase()} ·{" "}
                      <span className={lapsed ? "text-amber-300/80" : undefined}>
                        {lapsed ? "ended" : "renews"}{" "}
                        {formatDate(subscription.currentPeriodEnd)}
                      </span>
                      {subscription.cancelsAt && (
                        <> · cancels at period end</>
                      )}
                    </p>
                  </div>

                  <Badge
                    variant="outline"
                    className={cn(
                      "shrink-0 border-white/15",
                      subscription.status === "ACTIVE"
                        ? "text-emerald-400"
                        : subscription.status === "SUSPENDED"
                          ? "text-amber-300"
                          : "text-white/60"
                    )}
                  >
                    {subscription.status}
                  </Badge>
                </Link>
              </li>
            )
          })}
        </ul>
      )}

      <AdminPager
        base="/admin/subscriptions"
        params={{ status: active || undefined }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
