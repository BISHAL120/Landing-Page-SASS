import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { JobRetry } from "@/components/admin/job-retry"
import { Badge } from "@/components/ui/badge"
import { getJobsSummary, listOutboxEvents } from "@/lib/admin/queries"
import { formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * Asynchronous work, and what is stuck.
 *
 * The outbox is written inside the payment transaction and drained by the
 * maintenance sweep, so an event that has exhausted its retries is a side effect
 * a merchant never received — a customer receipt, a merchant notification. This
 * screen is the only way to see that and to put one back in the queue.
 *
 * The raw payload is deliberately not shown: it carries order and customer data,
 * and triage needs the topic and the error.
 */

const FILTERS = [
  { value: "ATTENTION", label: "Needs attention" },
  { value: "DEAD_LETTER", label: "Dead letter" },
  { value: "FAILED", label: "Failed" },
  { value: "PENDING", label: "Queued" },
  { value: "DELIVERED", label: "Delivered" },
  { value: "ALL", label: "All" },
] as const

type FilterValue = (typeof FILTERS)[number]["value"]

function isFilter(value: unknown): value is FilterValue {
  return typeof value === "string" && FILTERS.some((f) => f.value === value)
}

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; offset?: string }>
}) => {
  const { status, offset } = await searchParams
  const active = isFilter(status) ? status : "ATTENTION"
  const pageOffset = Math.max(0, Number(offset) || 0)

  const [summary, { events, total }] = await Promise.all([
    getJobsSummary(),
    listOutboxEvents({ status: active, offset: pageOffset }),
  ])

  const counters = [
    { label: "Queued", value: summary.pending },
    { label: "Failed", value: summary.failed },
    { label: "Dead letter", value: summary.deadLetter },
    {
      label: "Unmatched payment events",
      value: summary.unprocessedPaymentEvents,
      hint: "Provider callbacks stored but not applied to an order",
    },
    {
      label: "Failed provisioning",
      value: summary.failedProvisioning,
      hint: "Tenant databases that failed to provision",
    },
  ]

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Jobs
        </h1>
        <p className="mt-1 text-sm text-white/50">
          Queued side effects and the ones that stopped.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {counters.map((counter) => (
          <div
            key={counter.label}
            className="rounded-xl border border-white/10 bg-[#121212] p-4"
          >
            <p className="text-sm text-white/50">{counter.label}</p>
            <p
              className={cn(
                "mt-2 text-2xl font-semibold",
                counter.value > 0 ? "text-white" : "text-white/30"
              )}
            >
              {formatNumber(counter.value)}
            </p>
            {counter.hint && (
              <p className="mt-1.5 text-xs text-white/35">{counter.hint}</p>
            )}
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((filter) => (
          <Link
            key={filter.value}
            href={
              filter.value === "ATTENTION"
                ? "/admin/jobs"
                : `/admin/jobs?status=${filter.value}`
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

      {events.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            Nothing here
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {active === "ATTENTION"
              ? "No job is stuck. This is the state you want."
              : "Nothing with that status."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {events.map((event) => (
            <li
              key={event.id}
              className="flex flex-wrap items-start justify-between gap-4 px-4 py-4"
            >
              <div className="min-w-0">
                <p className="flex items-center gap-2">
                  <span className="font-mono text-xs text-white/80">
                    {event.topic}
                  </span>
                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      event.status === "DELIVERED"
                        ? "text-emerald-400"
                        : event.status === "DEAD_LETTER"
                          ? "text-red-300"
                          : "text-amber-300"
                    )}
                  >
                    {event.status}
                  </Badge>
                </p>

                <p className="mt-1 text-xs text-white/45">
                  {event.workspaceName} · {formatNumber(event.attempts)}{" "}
                  {event.attempts === 1 ? "attempt" : "attempts"}
                </p>

                {event.lastError && (
                  <p className="mt-1 max-w-xl text-xs text-red-300/80">
                    {event.lastError}
                  </p>
                )}
              </div>

              <JobRetry eventId={event.id} status={event.status} />
            </li>
          ))}
        </ul>
      )}

      <AdminPager
        base="/admin/jobs"
        params={{ status: active === "ATTENTION" ? undefined : active }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
