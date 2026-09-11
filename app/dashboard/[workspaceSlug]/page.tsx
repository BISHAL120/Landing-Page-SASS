import Link from "next/link"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  getUsage,
  canUseFeature,
  type UsageSnapshot,
} from "@/lib/entitlements/service"
import { formatBytes, formatNumber, usageRatio } from "@/lib/format"
import { ROLE_LABELS, hasPermission } from "@/lib/permissions"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { getPlanSummary, listWorkspaceMembers } from "@/lib/workspaces/queries"
import { listStores, storeAllowanceFromUsage } from "@/lib/stores/queries"
import { getStoreAllowance } from "@/lib/stores/queries"
import { cn } from "@/lib/utils"

/** Resources shown on the overview, in display order. */
const METERED_RESOURCES = [
  { key: "stores.max", label: "Stores", format: formatNumber },
  { key: "orders.monthly", label: "Orders this month", format: formatNumber },
  { key: "team.members", label: "Team members", format: formatNumber },
  { key: "storage.bytes", label: "Storage", format: formatBytes },
] as const

/** Feature flags worth surfacing, and what they unlock. */
const FEATURES = [
  { key: "analytics.basic", label: "Basic analytics" },
  { key: "analytics.advanced", label: "Advanced analytics" },
  { key: "domains.custom", label: "Custom domains" },
  { key: "integrations.meta_conversion", label: "Meta conversion tracking" },
] as const

function UsageMeter({
  label,
  usage,
  format,
}: {
  label: string
  usage: UsageSnapshot | null
  format: (value: number | null) => string
}) {
  if (!usage) {
    return (
      <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
        <p className="text-sm text-white/50">{label}</p>
        <p className="mt-2 text-sm text-white/30">Not metered on this plan</p>
      </div>
    )
  }

  const used = usage.used + usage.reserved
  const ratio = usageRatio(used, usage.hardLimit)
  const isUnlimited = usage.hardLimit === null
  // Warn before the wall, so the banner is a nudge rather than an obituary.
  const isNearLimit = !isUnlimited && ratio >= 0.8

  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm text-white/50">{label}</p>
        <p className="text-sm font-medium text-white">
          {format(used)}
          <span className="text-white/40">
            {" / "}
            {isUnlimited ? "Unlimited" : format(usage.hardLimit)}
          </span>
        </p>
      </div>

      <div
        className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10"
        role="progressbar"
        aria-label={label}
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={usage.hardLimit ?? undefined}
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width]",
            isNearLimit ? "bg-amber-500" : "bg-[#FF5C00]"
          )}
          style={{ width: `${Math.round(ratio * 100)}%` }}
        />
      </div>

      {usage.reserved > 0 && (
        <p className="mt-2 text-xs text-white/40">
          {format(usage.reserved)} held in flight
        </p>
      )}
    </div>
  )
}

const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>
}) => {
  const { workspaceSlug } = await params
  const { membership, workspace } = await requireWorkspaceBySlug(workspaceSlug)

  // Creating a store consumes a plan slot, so the call to action is only shown
  // to somebody who is allowed to spend one.
  const canCreateStore = hasPermission(membership.role, "store.create")

  const [plan, members, usages, features, stores] = await Promise.all([
    getPlanSummary(workspace.id),
    listWorkspaceMembers(workspace.id),
    Promise.all(
      METERED_RESOURCES.map(async (resource) => ({
        ...resource,
        usage: await getUsage(workspace.id, resource.key),
      }))
    ),
    Promise.all(
      FEATURES.map(async (feature) => ({
        ...feature,
        enabled: await canUseFeature(workspace.id, feature.key),
      }))
    ),
    listStores(workspace.id),
  ])

  // Derived from the meter above rather than fetched again: `getStoreAllowance`
  // issues its own limit and usage lookups, and the usage one was asking for a
  // number this page had already been given. The fallback keeps the answer
  // correct if the resource is ever unmetered, where there is no snapshot to
  // derive from.
  const storeMeter =
    usages.find((resource) => resource.key === "stores.max")?.usage ?? null
  const allowance =
    storeAllowanceFromUsage(storeMeter) ?? (await getStoreAllowance(workspace.id))

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            {workspace.name}
          </h1>
          <p className="mt-1 text-sm text-white/50">Your workspace overview.</p>
        </div>

        {plan && (
          <div className="flex items-center gap-2">
            <Badge className="border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]">
              {plan.planName}
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                "border-white/15",
                plan.status === "ACTIVE" ? "text-emerald-400" : "text-amber-400"
              )}
            >
              {plan.status}
            </Badge>
          </div>
        )}
      </div>

      <section aria-labelledby="usage-heading" className="flex flex-col gap-4">
        <h2
          id="usage-heading"
          className="text-sm font-medium tracking-wide text-white/40 uppercase"
        >
          Usage this period
        </h2>

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {usages.map((resource) => (
            <UsageMeter
              key={resource.key}
              label={resource.label}
              usage={resource.usage}
              format={resource.format}
            />
          ))}
        </div>
      </section>

      <div className="grid gap-8 lg:grid-cols-2">
        <section
          aria-labelledby="features-heading"
          className="flex flex-col gap-4"
        >
          <h2
            id="features-heading"
            className="text-sm font-medium tracking-wide text-white/40 uppercase"
          >
            Included in your plan
          </h2>

          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {features.map((feature) => (
              <li
                key={feature.key}
                className="flex items-center justify-between gap-4 px-4 py-3"
              >
                <span
                  className={cn(
                    "text-sm",
                    feature.enabled ? "text-white/80" : "text-white/35"
                  )}
                >
                  {feature.label}
                </span>
                <span
                  className={cn(
                    "text-xs font-medium",
                    feature.enabled ? "text-emerald-400" : "text-white/30"
                  )}
                >
                  {feature.enabled ? "Included" : "Not included"}
                </span>
              </li>
            ))}
          </ul>

          {hasPermission(membership.role, "billing.manage") && (
            <p className="text-xs text-white/40">
              Plans and billing arrive with the billing phase.
            </p>
          )}
        </section>

        <section
          aria-labelledby="members-heading"
          className="flex flex-col gap-4"
        >
          <h2
            id="members-heading"
            className="text-sm font-medium tracking-wide text-white/40 uppercase"
          >
            Team
          </h2>

          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {members.map((member) => (
              <li
                key={member.userId}
                className="flex items-center justify-between gap-4 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-white/80">
                    {member.fullName ?? member.email}
                  </p>
                  {member.fullName && (
                    <p className="truncate text-xs text-white/40">
                      {member.email}
                    </p>
                  )}
                </div>
                <span className="shrink-0 text-xs font-medium text-white/50">
                  {ROLE_LABELS[member.role]}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section
        aria-labelledby="next-heading"
        className="flex flex-col gap-4 rounded-xl border border-dashed border-white/15 p-5"
      >
        <h2
          id="next-heading"
          className="text-sm font-medium tracking-wide text-white/40 uppercase"
        >
          {stores.length === 0 ? "Get started" : "Next"}
        </h2>

        {stores.length === 0 ? (
          <>
            <p className="text-sm text-white/60">
              You have a workspace, but no store yet. A store is a
              single-product landing page shoppers can buy from - it is the
              first thing to build.
            </p>

            {canCreateStore && allowance.canCreate ? (
              <Button
                asChild
                className="mt-1 h-11 w-fit rounded-lg bg-[#FF5C00] px-6 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
              >
                <Link href={`/dashboard/${workspaceSlug}/stores/new`}>
                  Create your first store
                </Link>
              </Button>
            ) : (
              <p className="text-sm text-amber-300/80">
                You do not have permission to create stores in this workspace.
                Ask an owner or admin.
              </p>
            )}
          </>
        ) : (
          <>
            <p className="text-sm text-white/60">
              {stores.length === 1
                ? "You have one store."
                : `You have ${stores.length} stores.`}{" "}
              {allowance.limit === null
                ? "Your plan allows unlimited stores."
                : `${allowance.remaining} of ${allowance.limit} store slots remaining.`}
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                asChild
                variant="outline"
                className="h-10 w-fit rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
              >
                <Link href={`/dashboard/${workspaceSlug}/stores`}>
                  View all stores
                </Link>
              </Button>

              {canCreateStore && allowance.canCreate && (
                <Button
                  asChild
                  className="h-10 w-fit rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
                >
                  <Link href={`/dashboard/${workspaceSlug}/stores/new`}>
                    Create another store
                  </Link>
                </Button>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  )
}

export default Page
