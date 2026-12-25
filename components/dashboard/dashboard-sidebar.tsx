"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Add01Icon,
  Alert01Icon,
  Analytics01Icon,
  CallIcon,
  Chat01Icon,
  DashboardSquare01Icon,
  Invoice01Icon,
  LockIcon,
  Megaphone01Icon,
  Package01Icon,
  Settings01Icon,
  ShoppingBag01Icon,
  Store01Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons"

import { cn } from "@/lib/utils"
import {
  hasPermission,
  type Permission,
  type WorkspaceRole,
} from "@/lib/permissions"
import { SIDEBAR_UPGRADE_HINT } from "@/lib/dashboard/sidebar"

type NavItem = {
  label: string
  /** Suffix appended to /dashboard/[workspaceSlug]. */
  href: string
  /**
   * A path prefix for a page that lives outside the dashboard shell. Billing
   * does, so it stays reachable when a lapsed plan closes the dashboard.
   */
  absoluteBase?: string
  icon: typeof Store01Icon
  /** False while the section is not built yet. */
  available: boolean
  /**
   * Plan feature this section needs. A section the workspace's plan does not
   * include is shown locked rather than hidden, so a merchant can see what a
   * higher plan would give them (requirement 8.2).
   */
  featureKey?: string
  /**
   * Permission the section's own page requires.
   *
   * The page enforces it regardless; this only decides whether the sidebar
   * offers a link that would bounce the merchant straight back out.
   */
  permission?: Permission
  /** Optional unread/active count badge resolved on the server. */
  badgeKey?: "lowStock"
}

const NAV_ITEMS: NavItem[] = [
  { label: "Overview", href: "", icon: DashboardSquare01Icon, available: true },
  {
    label: "Stores",
    href: "/stores",
    icon: Store01Icon,
    available: true,
    permission: "store.manage",
  },
  {
    label: "Orders",
    href: "/orders",
    icon: ShoppingBag01Icon,
    available: true,
    // STAFF holds order.view, so this is reachable by every member; the detail
    // page separates seeing an order from changing it.
    permission: "order.view",
  },
  {
    label: "Call queue",
    href: "/call-queue",
    icon: CallIcon,
    available: true,
    permission: "order.view",
  },
  {
    label: "Incomplete orders",
    href: "/incomplete-orders",
    icon: Chat01Icon,
    available: true,
    permission: "order.view",
  },
  {
    label: "Low stock",
    href: "/low-stock",
    icon: Alert01Icon,
    available: true,
    permission: "order.view",
    badgeKey: "lowStock",
  },
  {
    label: "Customers",
    href: "/customers",
    icon: UserGroupIcon,
    available: true,
    permission: "customer.view",
  },
  {
    label: "Analytics",
    href: "/analytics",
    icon: Analytics01Icon,
    available: true,
    // Must match an entry in SIDEBAR_FEATURE_KEYS (lib/dashboard/sidebar.ts),
    // which is what the layout resolves to answer this question.
    featureKey: "analytics.basic",
    // The page enforces this too; between them, a role that cannot see the
    // report is not offered a link that bounces it straight back out.
    permission: "analytics.view",
  },
  {
    label: "Marketplace",
    href: "/marketplace",
    icon: Package01Icon,
    available: true,
  },
  {
    label: "Billing",
    href: "",
    absoluteBase: "/billing",
    icon: Invoice01Icon,
    available: true,
    permission: "billing.manage",
  },
  {
    label: "Team",
    href: "/team",
    icon: Megaphone01Icon,
    available: true,
    permission: "team.manage",
  },
  {
    label: "Settings",
    href: "/settings",
    icon: Settings01Icon,
    available: false,
  },
]

export function DashboardSidebar({
  workspaceSlug,
  role,
  features,
  planName,
  canUpgrade,
  lowStockCount = 0,
}: {
  workspaceSlug: string
  role: WorkspaceRole
  /** Plan feature flags, resolved on the server for SIDEBAR_FEATURE_KEYS. */
  features: Record<string, boolean>
  planName: string | null
  /** False when the workspace is already on the highest plan. */
  canUpgrade: boolean
  /** Count of active low-stock alerts shown beside the Low stock nav item. */
  lowStockCount?: number
}) {
  const pathname = usePathname()
  const base = `/dashboard/${workspaceSlug}`

  return (
    <nav aria-label="Workspace" className="flex flex-col gap-0.5">
      {NAV_ITEMS.map((item) => {
        const href = item.absoluteBase
          ? `${item.absoluteBase}/${workspaceSlug}`
          : `${base}${item.href}`
        // A section stays highlighted while its own sub-pages are open, so the
        // sidebar does not go blank on /stores/new.
        const isActive =
          item.href === ""
            ? pathname === href
            : pathname === href || pathname.startsWith(`${href}/`)

        const permitted =
          item.available &&
          (!item.permission || hasPermission(role, item.permission))
        const entitled = item.featureKey
          ? features[item.featureKey] === true
          : true

        if (!permitted || !entitled) {
          // Two different reasons a section is unavailable, and they need
          // different words: one is a plan the merchant can change, the other is
          // work that has not shipped yet.
          const reason = !entitled
            ? "Not included in your plan"
            : item.permission
              ? "Your role does not have access to this section"
              : "Coming in a later phase"

          return (
            <span
              key={item.label}
              aria-disabled="true"
              title={reason}
              className="flex cursor-not-allowed items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm text-white/40"
            >
              <span className="flex items-center gap-2.5">
                <HugeiconsIcon icon={item.icon} className="size-4" />
                {item.label}
              </span>

              {!entitled && (
                <span className="flex items-center gap-1 text-[10px] font-medium tracking-wide text-white/45 uppercase">
                  <HugeiconsIcon icon={LockIcon} className="size-3" />
                  Plan
                </span>
              )}
            </span>
          )
        }

        return (
          <Link
            key={item.label}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]",
              isActive
                ? "bg-[#FF5C00]/10 font-medium text-[#FF5C00]"
                : "text-white/65 hover:bg-white/5 hover:text-white"
            )}
          >
            <span className="flex items-center gap-2.5">
              <HugeiconsIcon icon={item.icon} className="size-4" />
              {item.label}
            </span>
            {item.badgeKey === "lowStock" && lowStockCount > 0 && (
              <span className="rounded-full bg-red-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-red-300">
                {lowStockCount}
              </span>
            )}
          </Link>
        )
      })}

      <div className="mt-4 flex flex-col gap-3 border-t border-white/10 pt-4">
        {/* One workspace can hold several stores; a merchant needs a way to
            start another from inside the dashboard, not only at onboarding. */}
        <Link
          href="/onboarding?new=1"
          className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-white/55 transition-colors hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
        >
          <HugeiconsIcon icon={Add01Icon} className="size-4" />
          Create workspace
        </Link>

        {/* The plan, as somewhere to go rather than a label. The upgrade hint
            used to be a sentence with nothing to act on, which is why a
            merchant reading it had no way to change plan. */}
        <Link
          href={`/billing/${workspaceSlug}`}
          className="group rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2.5 transition-colors hover:border-[#FF5C00]/40 hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
        >
          <span className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-white/60">
              {planName ? `${planName} plan` : "Plan"}
            </span>
            <span className="text-[11px] font-medium text-[#FF5C00]">
              {canUpgrade ? "Upgrade" : "Manage"}
            </span>
          </span>
          {canUpgrade && (
            <span className="mt-1 block text-[11px] leading-relaxed text-white/55">
              {SIDEBAR_UPGRADE_HINT}
            </span>
          )}
        </Link>
      </div>
    </nav>
  )
}
