"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Add01Icon,
  Analytics01Icon,
  DashboardSquare01Icon,
  Invoice01Icon,
  Megaphone01Icon,
  Package01Icon,
  Settings01Icon,
  ShoppingBag01Icon,
  Store01Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons"

import { cn } from "@/lib/utils"
import { hasPermission, type WorkspaceRole } from "@/lib/permissions"

type NavItem = {
  label: string
  /** Suffix appended to /dashboard/[workspaceSlug]. */
  href: string
  icon: typeof Store01Icon
  /** False while the section is not built yet. */
  available: boolean
}

const NAV_ITEMS: NavItem[] = [
  { label: "Overview", href: "", icon: DashboardSquare01Icon, available: true },
  { label: "Stores", href: "/stores", icon: Store01Icon, available: true },
  {
    label: "Orders",
    href: "/orders",
    icon: ShoppingBag01Icon,
    available: false,
  },
  {
    label: "Customers",
    href: "/customers",
    icon: UserGroupIcon,
    available: false,
  },
  {
    label: "Analytics",
    href: "/analytics",
    icon: Analytics01Icon,
    available: false,
  },
  {
    label: "Marketplace",
    href: "/marketplace",
    icon: Package01Icon,
    available: false,
  },
  { label: "Billing", href: "/billing", icon: Invoice01Icon, available: false },
  { label: "Team", href: "/team", icon: Megaphone01Icon, available: false },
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
}: {
  workspaceSlug: string
  role: WorkspaceRole
}) {
  const pathname = usePathname()
  const base = `/dashboard/${workspaceSlug}`
  // STAFF can read a workspace but has no store.manage, so a live-looking
  // "Stores" item would just bounce them back to the overview.
  const canManageStores = hasPermission(role, "store.manage")

  return (
    <nav aria-label="Workspace" className="flex flex-col gap-0.5">
      {NAV_ITEMS.map((item) => {
        const href = `${base}${item.href}`
        // A section stays highlighted while its own sub-pages are open, so the
        // sidebar does not go blank on /stores/new.
        const isActive =
          item.href === ""
            ? pathname === href
            : pathname === href || pathname.startsWith(`${href}/`)

        const available =
          item.href === "/stores" ? canManageStores : item.available

        if (!available) {
          return (
            <span
              key={item.label}
              aria-disabled="true"
              title={
                item.href === "/stores"
                  ? "Your role cannot manage stores"
                  : "Coming in a later phase"
              }
              className="flex cursor-not-allowed items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-white/25"
            >
              <HugeiconsIcon icon={item.icon} className="size-4" />
              {item.label}
            </span>
          )
        }

        return (
          <Link
            key={item.label}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors",
              isActive
                ? "bg-[#FF5C00]/10 font-medium text-[#FF5C00]"
                : "text-white/60 hover:bg-white/5 hover:text-white"
            )}
          >
            <HugeiconsIcon icon={item.icon} className="size-4" />
            {item.label}
          </Link>
        )
      })}

      {/* One workspace can hold several stores; a merchant needs a way to start
          another from inside the dashboard rather than only at onboarding. */}
      <Link
        href="/onboarding?new=1"
        className="mt-4 flex items-center gap-2.5 rounded-lg border-t border-white/10 px-3 pt-4 text-sm text-white/40 transition-colors hover:text-white"
      >
        <HugeiconsIcon icon={Add01Icon} className="size-4" />
        Create workspace
      </Link>
    </nav>
  )
}
