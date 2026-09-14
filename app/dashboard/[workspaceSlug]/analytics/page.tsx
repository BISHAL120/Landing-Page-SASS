import Link from "next/link"

import { AnalyticsTrafficChart } from "@/components/analytics/analytics-chart"
import { cn } from "@/lib/utils"
import {
  ANALYTICS_RANGES,
  analyticsWindow,
  getAnalyticsSummary,
  getTrafficBreakdown,
  isAnalyticsRange,
  type AnalyticsSummary,
  type AnalyticsRangeDays,
  type TrafficBreakdown,
} from "@/lib/analytics/queries"
import { canUseFeature } from "@/lib/entitlements/service"
import { formatNumber } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"
import { listStores } from "@/lib/stores/queries"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * Merchant analytics.
 *
 * Two gates, deliberately separate. The permission (`analytics.view`) decides
 * who inside the workspace may look; the entitlement decides whether the plan
 * includes looking at all. A Free workspace collects events but sees this page
 * locked, which is requirement 18.2 - the data is not withheld by hiding it in
 * the markup, it is never sent.
 */

const RANGE_LABELS: Record<AnalyticsRangeDays, string> = {
  7: "7 days",
  30: "30 days",
  90: "90 days",
}

/** A figure, or an explicit dash. Never a fabricated zero. */
function StatCard({
  label,
  value,
  hint,
}: {
  label: string
  value: string
  hint?: string
}) {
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

function Breakdown({
  title,
  values,
  emptyLabel,
}: {
  title: string
  values: Record<string, number>
  emptyLabel: string
}) {
  const entries = Object.entries(values).sort((a, b) => b[1] - a[1]).slice(0, 6)
  const total = entries.reduce((sum, [, count]) => sum + count, 0)

  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
      <p className="text-xs font-medium text-white/60">{title}</p>

      {entries.length === 0 || total === 0 ? (
        <p className="mt-3 text-sm text-white/35">{emptyLabel}</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {entries.map(([key, count]) => (
            <li key={key} className="flex items-center justify-between gap-3 text-sm">
              <span className="truncate text-white/70">{key}</span>
              <span className="shrink-0 tabular-nums text-white/50">
                {formatNumber(count)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function LockedPanel({
  title,
  description,
  workspaceSlug,
}: {
  title: string
  description: string
  workspaceSlug: string
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-5">
      <p className="text-sm font-medium text-white/80">{title}</p>
      <p className="mt-1.5 text-sm text-white/45">{description}</p>
      <Link
        href={`/billing/${workspaceSlug}`}
        className="mt-3 inline-block text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
      >
        Compare plans
      </Link>
    </div>
  )
}

function summaryRevenue(totals: AnalyticsSummary["totals"]): string | null {
  const entries = Object.entries(totals.revenueByCurrency)

  if (entries.length === 0) {
    return null
  }

  return entries
    .map(([currency, amount]) => formatPrice(amount, currency))
    .join(" + ")
}

const Page = async ({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>
  searchParams: Promise<{ range?: string; store?: string }>
}) => {
  const { workspaceSlug } = await params
  const query = await searchParams
  const { workspace } = await requireWorkspaceBySlug(workspaceSlug, "analytics.view")

  const requestedRange = Number(query.range)
  const rangeDays: AnalyticsRangeDays = isAnalyticsRange(requestedRange)
    ? requestedRange
    : 30

  const [basic, advanced, stores] = await Promise.all([
    canUseFeature(workspace.id, "analytics.basic"),
    canUseFeature(workspace.id, "analytics.advanced"),
    listStores(workspace.id),
  ])

  // A store id from the query string is only honoured when the workspace
  // actually owns it, so a stray id cannot be used to probe another tenant.
  const requestedStore = stores.some((store) => store.id === query.store)
    ? (query.store ?? null)
    : null

  // With a single store the choice is made for the merchant. The selector only
  // renders when there is something to choose between, so leaving this null
  // would put the per-store traffic breakdown behind a control that never
  // appears.
  const storeId = requestedStore ?? (stores.length === 1 ? stores[0]!.id : null)
  const selectedStore = stores.find((store) => store.id === storeId) ?? null

  const window = analyticsWindow(rangeDays)

  const base = `/dashboard/${workspaceSlug}/analytics`
  const rangeHref = (days: number) =>
    `${base}?range=${days}${storeId ? `&store=${storeId}` : ""}`
  const storeHref = (id: string | null) =>
    `${base}?range=${rangeDays}${id ? `&store=${id}` : ""}`

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Analytics
          </h1>
          <p className="mt-1 text-sm text-white/50">
            {selectedStore
              ? `Traffic and sales for ${selectedStore.name}.`
              : "Traffic and sales across every store in this workspace."}
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-white/10 p-1">
          {ANALYTICS_RANGES.map((days) => (
            <Link
              key={days}
              href={rangeHref(days)}
              aria-current={days === rangeDays ? "true" : undefined}
              className={cn(
                "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                days === rangeDays
                  ? "bg-[#FF5C00]/10 text-[#FF5C00]"
                  : "text-white/55 hover:bg-white/5 hover:text-white"
              )}
            >
              {RANGE_LABELS[days]}
            </Link>
          ))}
        </div>
      </div>

      {!basic ? (
        <LockedPanel
          title="Analytics is not included in your plan"
          description="Events are still being collected for this workspace. Moving to a plan with analytics reveals the history immediately - nothing recorded in the meantime is lost."
          workspaceSlug={workspaceSlug}
        />
      ) : (
        <AnalyticsBody
          workspaceId={workspace.id}
          workspaceSlug={workspaceSlug}
          storeId={storeId}
          stores={stores}
          storeHref={storeHref}
          advanced={advanced}
          from={window.from}
          to={window.to}
        />
      )}
    </div>
  )
}

async function AnalyticsBody({
  workspaceId,
  workspaceSlug,
  storeId,
  stores,
  storeHref,
  advanced,
  from,
  to,
}: {
  workspaceId: string
  workspaceSlug: string
  storeId: string | null
  stores: { id: string; name: string }[]
  storeHref: (id: string | null) => string
  advanced: boolean
  from: string
  to: string
}) {
  const summary = await getAnalyticsSummary({ workspaceId, storeId, from, to })

  if (!summary.ok) {
    // Said out loud rather than rendered as zeroes: a merchant cannot tell a
    // broken query from a quiet month, and would act on the wrong one.
    return (
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-5">
        <p className="text-sm text-amber-200/90">
          Analytics could not be read just now. This is a fault on our side, not a
          statement about your traffic - please try again in a moment.
        </p>
      </div>
    )
  }

  const { days, totals } = summary.data
  const conversionRate =
    totals.visitors > 0 ? (totals.paidOrders / totals.visitors) * 100 : null
  const revenue = summaryRevenue(totals)

  return (
    <>
      {stores.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={storeHref(null)}
            aria-current={storeId === null ? "true" : undefined}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
              storeId === null
                ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                : "border-white/10 text-white/55 hover:bg-white/5 hover:text-white"
            )}
          >
            All stores
          </Link>
          {stores.map((store) => (
            <Link
              key={store.id}
              href={storeHref(store.id)}
              aria-current={storeId === store.id ? "true" : undefined}
              className={cn(
                "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                storeId === store.id
                  ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                  : "border-white/10 text-white/55 hover:bg-white/5 hover:text-white"
              )}
            >
              {store.name}
            </Link>
          ))}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Page views" value={formatNumber(totals.pageViews)} />
        <StatCard
          label="Visitors"
          value={formatNumber(totals.visitors)}
          hint="Unique per day"
        />
        <StatCard label="Orders" value={formatNumber(totals.paidOrders)} />
        <StatCard
          label="Revenue"
          value={revenue ?? "—"}
          hint={totals.refundedOrders > 0 ? `${totals.refundedOrders} refunded` : undefined}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
          <p className="text-xs font-medium text-white/60">Traffic</p>
          <AnalyticsTrafficChart days={days} />
        </div>

        <StatCard
          label="Conversion rate"
          value={conversionRate === null ? "—" : `${conversionRate.toFixed(2)}%`}
          hint={
            conversionRate === null
              ? "No visitors in this period"
              : `${formatNumber(totals.checkoutStarts)} checkout starts`
          }
        />

        {/* Product views are collected and rolled up, but nothing on a
            single-product storefront emits them yet - the landing page *is* the
            product page. A card that read zero for every merchant would be a
            claim about their traffic rather than an absence of data, so it is
            not shown until the flow that produces it exists. */}
      </div>

      {advanced ? (
        <AdvancedPanels
          workspaceId={workspaceId}
          storeId={storeId}
          from={from}
          to={to}
          workspaceSlug={workspaceSlug}
        />
      ) : (
        <LockedPanel
          title="Traffic sources, devices and countries"
          description="Where your visitors came from is part of the advanced analytics plan. Page views and revenue above are already included."
          workspaceSlug={workspaceSlug}
        />
      )}
    </>
  )
}

async function AdvancedPanels({
  workspaceId,
  storeId,
  from,
  to,
  workspaceSlug,
}: {
  workspaceId: string
  storeId: string | null
  from: string
  to: string
  workspaceSlug: string
}) {
  // The breakdown is per store, so with "all stores" selected there is nothing
  // to break down - the workspace aggregate does not carry a dimension.
  if (!storeId) {
    return (
      <div className="rounded-xl border border-white/10 bg-[#121212] p-5">
        <p className="text-sm text-white/50">
          Choose a single store to see where its visitors came from.
        </p>
      </div>
    )
  }

  const traffic = await getTrafficBreakdown({ workspaceId, storeId, from, to })

  if (!traffic.ok) {
    return (
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-5">
        <p className="text-sm text-amber-200/90">
          The traffic breakdown could not be read just now. The figures above are
          unaffected.
        </p>
      </div>
    )
  }

  const data: TrafficBreakdown = traffic.data

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-white/40">
        Raw events are kept for 30 days, so this window is{" "}
        {data.from} to {data.to}.
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        <Breakdown
          title="Referrer"
          values={data.byReferrer}
          emptyLabel="No referrals recorded yet."
        />
        <Breakdown
          title="Device"
          values={data.byDevice}
          emptyLabel="No devices recorded yet."
        />
        <Breakdown
          title="Country"
          values={data.byCountry}
          emptyLabel="No countries recorded yet."
        />
      </div>
      <p className="text-xs text-white/25">
        Workspace {workspaceSlug} · visitors are counted per day, so a returning
        visitor counts once each day they visit.
      </p>
    </div>
  )
}

export default Page
