import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Coins01Icon,
  LockIcon,
  ShoppingBag01Icon,
  Tick02Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons"

import { StorefrontActions } from "@/components/stores/storefront-actions"
import { StoreStatusBadge } from "@/components/stores/store-status-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { getCommerceSummary } from "@/lib/commerce/queries"
import {
  getUsage,
  canUseFeature,
  type UsageSnapshot,
} from "@/lib/entitlements/service"
import { formatBytes, formatNumber, usageRatio } from "@/lib/format"
import { ROLE_LABELS, hasPermission } from "@/lib/permissions"
import { storefrontUrl } from "@/lib/storefront/host"
import { formatPrice } from "@/lib/stores/schema"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { getPlanSummary, listWorkspaceMembers } from "@/lib/workspaces/queries"
import { listStores, storeAllowanceFromUsage } from "@/lib/stores/queries"
import { getStoreAllowance } from "@/lib/stores/queries"
import { cn } from "@/lib/utils"

/**
 * Resources shown as meters, in display order.
 *
 * Orders is deliberately absent: it has a card of its own in the activity row,
 * and showing the same number in two places invites the two to disagree.
 */
const METERED_RESOURCES = [
  { key: "stores.max", label: "Stores", format: formatNumber },
  { key: "team.members", label: "Team members", format: formatNumber },
  { key: "storage.bytes", label: "Storage", format: formatBytes },
] as const

/**
 * Feature flags worth surfacing, with what each one unlocks.
 *
 * Everything is listed even when the plan does not include it: a merchant
 * deciding whether to pay needs to see what they would be paying for
 * (requirement 8.2), and a locked row is clearer than a missing one.
 */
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

function StatCard({
  label,
  icon,
  hint,
  children,
}: {
  label: string
  icon: typeof ShoppingBag01Icon
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
      <div className="flex items-center gap-2 text-white/45">
        <HugeiconsIcon icon={icon} className="size-3.5" />
        <p className="text-sm">{label}</p>
      </div>
      <div className="mt-2">{children}</div>
      {hint && <p className="mt-1.5 text-xs text-white/35">{hint}</p>}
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
  const canEditPage = hasPermission(membership.role, "page.edit")
  const canManageStore = hasPermission(membership.role, "store.manage")

  const [plan, members, usages, features, stores, commerce, orderUsage] =
    await Promise.all([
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
      getCommerceSummary(workspace.id),
      // Presented as an activity stat rather than a resource meter, so it is
      // fetched here instead of through METERED_RESOURCES.
      getUsage(workspace.id, "orders.monthly"),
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

  const publishedStores = stores.filter((store) => store.status === "PUBLISHED")
  const revenueEntries = Object.entries(commerce.revenueByCurrency)
  const ordersHeld = orderUsage
    ? orderUsage.used + orderUsage.reserved
    : null
  const ordersRemaining =
    orderUsage && orderUsage.hardLimit !== null
      ? Math.max(orderUsage.hardLimit - (orderUsage.used + orderUsage.reserved), 0)
      : null

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            {workspace.name}
          </h1>
          <p className="mt-1 text-sm text-white/50">Your workspace overview.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {plan && (
            <>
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
            </>
          )}

          {canCreateStore && allowance.canCreate && (
            <Button
              asChild
              className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
            >
              <Link href={`/dashboard/${workspaceSlug}/stores/new`}>
                Create store
              </Link>
            </Button>
          )}
        </div>
      </div>

      {/* Stores come first: they are what the workspace exists to hold, and the
          address a merchant needs to hand out lives on the card. */}
      <section aria-labelledby="stores-heading" className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <h2
            id="stores-heading"
            className="text-sm font-medium tracking-wide text-white/40 uppercase"
          >
            Your stores
          </h2>

          {stores.length > 0 && (
            <Link
              href={`/dashboard/${workspaceSlug}/stores`}
              className="text-xs font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
            >
              Manage stores
            </Link>
          )}
        </div>

        {stores.length === 0 ? (
          <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-white/15 p-6">
            <p className="text-sm text-white/60">
              No store yet. A store is a single-product landing page shoppers can
              buy from - it is the first thing to build.
            </p>
            {canCreateStore && allowance.canCreate && (
              <Button
                asChild
                className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
              >
                <Link href={`/dashboard/${workspaceSlug}/stores/new`}>
                  Create your first store
                </Link>
              </Button>
            )}
          </div>
        ) : (
          <ul className="grid gap-4 xl:grid-cols-2">
            {stores.map((store) => (
              <li
                key={store.id}
                className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link
                      href={`/dashboard/${workspaceSlug}/stores/${store.id}`}
                      className="truncate text-sm font-semibold text-white transition-colors hover:text-[#FF5C00]"
                    >
                      {store.name}
                    </Link>
                    <p className="mt-0.5 truncate text-xs text-white/40">
                      {store.productTitle ? (
                        <>
                          {store.productTitle}
                          {store.priceMinor !== null && (
                            <span className="text-white/60">
                              {" · "}
                              {formatPrice(store.priceMinor, store.currency)}
                            </span>
                          )}
                        </>
                      ) : (
                        "Product not added yet"
                      )}
                    </p>
                  </div>

                  <StoreStatusBadge status={store.status} />
                </div>

                <StorefrontActions
                  url={storefrontUrl(store.hostname)}
                  isLive={store.status === "PUBLISHED"}
                />

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    asChild
                    size="sm"
                    variant="outline"
                    className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
                  >
                    <Link href={`/dashboard/${workspaceSlug}/stores/${store.id}`}>
                      Open
                    </Link>
                  </Button>

                  {canEditPage && (
                    <Button
                      asChild
                      size="sm"
                      variant="outline"
                      className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
                    >
                      <Link
                        href={`/dashboard/${workspaceSlug}/stores/${store.id}/editor`}
                      >
                        Edit page
                      </Link>
                    </Button>
                  )}

                  {canManageStore && (
                    <Button
                      asChild
                      size="sm"
                      variant="outline"
                      className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
                    >
                      <Link
                        href={`/dashboard/${workspaceSlug}/stores/${store.id}/product`}
                      >
                        Product
                      </Link>
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="activity-heading"
        className="flex flex-col gap-4"
      >
        <h2
          id="activity-heading"
          className="text-sm font-medium tracking-wide text-white/40 uppercase"
        >
          Activity
        </h2>

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label="Orders this month"
            icon={ShoppingBag01Icon}
            hint={
              ordersRemaining === null
                ? orderUsage
                  ? "Unlimited on your plan"
                  : undefined
                : `${formatNumber(ordersRemaining)} left this period`
            }
          >
            <p className="text-2xl font-semibold text-white">
              {formatNumber(ordersHeld)}
              {orderUsage?.hardLimit !== null && orderUsage && (
                <span className="text-base font-normal text-white/40">
                  {" / "}
                  {formatNumber(orderUsage.hardLimit)}
                </span>
              )}
            </p>
          </StatCard>

          <StatCard
            label="Paid orders"
            icon={Tick02Icon}
            hint={
              commerce.ordersAwaitingPayment > 0
                ? `${formatNumber(commerce.ordersAwaitingPayment)} awaiting payment`
                : undefined
            }
          >
            <p className="text-2xl font-semibold text-white">
              {formatNumber(commerce.ordersPaid)}
            </p>
          </StatCard>

          <StatCard label="Customers" icon={UserGroupIcon}>
            <p className="text-2xl font-semibold text-white">
              {formatNumber(commerce.customersTotal)}
            </p>
          </StatCard>

          <StatCard label="Revenue" icon={Coins01Icon}>
            {revenueEntries.length === 0 ? (
              <p className="text-2xl font-semibold text-white/30">
                {formatPrice(0, "USD")}
              </p>
            ) : (
              revenueEntries.map(([currency, amount]) => (
                <p key={currency} className="text-2xl font-semibold text-white">
                  {formatPrice(amount, currency)}
                </p>
              ))
            )}
          </StatCard>
        </div>

        {commerce.ordersWithheld > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3">
            <p className="text-sm text-white/75">
              <span className="font-medium text-amber-300">
                {formatNumber(commerce.ordersWithheld)}{" "}
                {commerce.ordersWithheld === 1 ? "order is" : "orders are"} past your
                plan&rsquo;s limit.
              </span>{" "}
              The sales went through and the shoppers were served &mdash; their
              details are held until you upgrade.
            </p>

            <Link
              href={`/dashboard/${workspaceSlug}/billing`}
              className="shrink-0 text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
            >
              See plans
            </Link>
          </div>
        )}

        {commerce.ordersTotal === 0 && (
          <p className="text-xs text-white/40">
            Orders and customers appear here as shoppers check out. Publishing a
            store makes its page public, and the checkout flow that takes the
            order is still being built.
          </p>
        )}
      </section>

      <section aria-labelledby="usage-heading" className="flex flex-col gap-4">
        <h2
          id="usage-heading"
          className="text-sm font-medium tracking-wide text-white/40 uppercase"
        >
          Usage this period
        </h2>

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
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
            Your plan
          </h2>

          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {features.map((feature) => (
              <li
                key={feature.key}
                className="flex items-center justify-between gap-4 px-4 py-3"
              >
                <span
                  className={cn(
                    "flex items-center gap-2 text-sm",
                    feature.enabled ? "text-white/80" : "text-white/35"
                  )}
                >
                  {!feature.enabled && (
                    <HugeiconsIcon icon={LockIcon} className="size-3.5" />
                  )}
                  {feature.label}
                </span>
                <span
                  className={cn(
                    "shrink-0 text-xs font-medium",
                    feature.enabled ? "text-emerald-400" : "text-white/30"
                  )}
                >
                  {feature.enabled ? "Included" : "Not included"}
                </span>
              </li>
            ))}
          </ul>

          {features.some((feature) => !feature.enabled) && (
            <p className="text-xs text-white/40">
              Locked features stay disabled on this plan. Changing plan arrives
              with the billing phase.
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
              You have a workspace, but no store yet. Create one to choose its
              web address and start building the page.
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
        ) : publishedStores.length > 0 ? (
          <>
            <p className="text-sm text-white/60">
              {publishedStores.length === 1
                ? "Your store is live at"
                : `${publishedStores.length} stores are live, including`}{" "}
              <span className="font-mono text-white/80">
                {publishedStores[0].hostname}
              </span>
              .{" "}
              {allowance.limit === null
                ? "Your plan allows unlimited stores."
                : `${allowance.remaining} of ${allowance.limit} store slots remaining.`}
            </p>

            <StorefrontActions
              url={storefrontUrl(publishedStores[0].hostname)}
              isLive
              showUrl={false}
            />
          </>
        ) : (
          <>
            <p className="text-sm text-white/60">
              {stores.length === 1
                ? "Your store is not live yet."
                : `None of your ${stores.length} stores are live yet.`}{" "}
              Publish a page to put it on its web address.
            </p>

            {canEditPage && (
              <Button
                asChild
                className="mt-1 h-11 w-fit rounded-lg bg-[#FF5C00] px-6 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
              >
                <Link
                  href={`/dashboard/${workspaceSlug}/stores/${stores[0].id}/editor`}
                >
                  Open the page editor
                </Link>
              </Button>
            )}
          </>
        )}
      </section>
    </div>
  )
}

export default Page
