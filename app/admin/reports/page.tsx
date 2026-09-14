import Link from "next/link"

import { cn } from "@/lib/utils"
import {
  getPlatformReport,
  type PlatformReport,
  type ReportProviderRow,
} from "@/lib/admin/queries"
import { formatDateTime, formatNumber } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"

/**
 * Platform reporting.
 *
 * Read from the daily projections rather than from live tables, which is what
 * keeps a report from fanning out across every tenant (requirement 20.1). The
 * cost of that choice is staleness, so the freshness of the last rollup is
 * printed at the top rather than left for somebody to wonder about.
 */

const RANGES = [7, 30, 90] as const

function isRange(value: unknown): value is (typeof RANGES)[number] {
  return typeof value === "number" && (RANGES as readonly number[]).includes(value)
}

function totalRevenue(providers: ReportProviderRow[]): string | null {
  const totals: Record<string, number> = {}

  for (const provider of providers) {
    for (const [currency, amount] of Object.entries(provider.amountByCurrency)) {
      totals[currency] = (totals[currency] ?? 0) + amount
    }
  }

  const entries = Object.entries(totals)

  if (entries.length === 0) {
    return null
  }

  return entries.map(([currency, amount]) => formatPrice(amount, currency)).join(" + ")
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
      <p className="text-xs text-white/50">{label}</p>
      <p className="mt-1 font-heading text-2xl font-semibold tracking-tight text-white">
        {value}
      </p>
      {hint && <p className="mt-1 text-xs text-white/40">{hint}</p>}
    </div>
  )
}

function ReportBody({ report }: { report: PlatformReport }) {
  const freshness = report.freshness.find((entry) => entry.name === "reporting")

  return (
    <>
      <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
        <p className="text-xs text-white/50">
          {freshness?.lastRunAt
            ? `Projections last rebuilt ${formatDateTime(freshness.lastRunAt)}`
            : "The projections have not been rebuilt yet"}
        </p>
        {freshness?.note && (
          <p className="mt-1 text-xs text-white/35">{freshness.note}</p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Active workspaces" value={formatNumber(report.counts.activeWorkspaces)} />
        <Stat label="Published stores" value={formatNumber(report.counts.publishedStores)} />
        <Stat
          label="Orders paid"
          value={formatNumber(report.counts.paidOrders)}
          hint="All time"
        />
        <Stat label="Processed" value={totalRevenue(report.providers) ?? "—"} />
      </div>

      <div className="rounded-xl border border-white/10 bg-[#121212]">
        <div className="border-b border-white/10 px-4 py-3">
          <p className="text-sm font-medium text-white/80">Payment providers</p>
          <p className="mt-0.5 text-xs text-white/40">
            {report.from} to {report.to}
          </p>
        </div>

        {report.providers.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-white/35">
            No payment attempts in this period.
          </p>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {report.providers.map((provider) => (
              <li
                key={provider.providerKey}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div>
                  <p className="text-sm font-medium text-white/85">
                    {provider.providerKey}
                  </p>
                  <p className="mt-0.5 text-xs text-white/40">
                    {formatNumber(provider.attempts)} attempts ·{" "}
                    {formatNumber(provider.failed)} failed ·{" "}
                    {formatNumber(provider.expired)} expired
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm tabular-nums text-white/85">
                    {formatNumber(provider.succeeded)} paid
                  </p>
                  <p className="mt-0.5 text-xs tabular-nums text-[#FF5C00]">
                    {Object.entries(provider.amountByCurrency)
                      .map(([currency, amount]) => formatPrice(amount, currency))
                      .join(" + ") || "—"}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded-xl border border-white/10 bg-[#121212]">
        <div className="border-b border-white/10 px-4 py-3">
          <p className="text-sm font-medium text-white/80">Daily</p>
        </div>

        {report.daily.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-white/35">
            Nothing recorded in this period.
          </p>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {[...report.daily].reverse().map((day) => (
              <li
                key={day.day}
                className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
              >
                <span className="text-white/60">{day.day}</span>
                <span className="tabular-nums text-white/45">
                  {formatNumber(day.succeeded)} paid
                  {day.failed > 0 ? ` · ${formatNumber(day.failed)} failed` : ""}
                </span>
                <span className="tabular-nums text-white/70">
                  {Object.entries(day.amountByCurrency)
                    .map(([currency, amount]) => formatPrice(amount, currency))
                    .join(" + ") || "—"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )
}

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>
}) => {
  const query = await searchParams
  const requested = Number(query.range)
  const days = isRange(requested) ? requested : 30

  const report = await getPlatformReport(days)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Reports
          </h1>
          <p className="mt-1 text-sm text-white/50">
            Platform totals, rebuilt from the daily projections.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-white/10 p-1">
          {RANGES.map((option) => (
            <Link
              key={option}
              href={`/admin/reports?range=${option}`}
              aria-current={option === days ? "true" : undefined}
              className={cn(
                "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                option === days
                  ? "bg-[#FF5C00]/10 text-[#FF5C00]"
                  : "text-white/55 hover:bg-white/5 hover:text-white"
              )}
            >
              {option} days
            </Link>
          ))}
        </div>
      </div>

      {report.ok ? (
        <ReportBody report={report.data} />
      ) : (
        // Not rendered as zeroes. An operator cannot tell a broken read from a
        // genuinely quiet platform, and would act on the wrong one.
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-5">
          <p className="text-sm text-amber-200/90">
            The report could not be read: {report.error}
          </p>
        </div>
      )}
    </div>
  )
}

export default Page
