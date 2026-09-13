"use client"

import type { ComponentProps } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Building01Icon,
  Clock01Icon,
  Coins01Icon,
  DashboardSquare01Icon,
  GlobeIcon,
  Invoice01Icon,
  ReceiptTextIcon,
  RefreshIcon,
  ServerStack01Icon,
  Shield01Icon,
  ShoppingBag01Icon,
  Store01Icon,
  UserIcon,
} from "@hugeicons/core-free-icons"

import {
  AdminNavMain,
  type AdminNavGroup,
} from "@/components/admin/admin-nav-main"
import { AdminNavUser } from "@/components/admin/admin-nav-user"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar"

/**
 * The operator navigation.
 *
 * Grouped by the question an operator is answering: which tenant is this
 * (Platform), what is the platform doing (Operations), and what does it sell
 * (Commercial).
 */
const NAV_GROUPS: AdminNavGroup[] = [
  {
    label: "Platform",
    items: [
      { title: "Overview", url: "/admin", icon: DashboardSquare01Icon },
      { title: "Workspaces", url: "/admin/workspaces", icon: Building01Icon },
      { title: "Tenants", url: "/admin/tenants", icon: ServerStack01Icon },
      { title: "Stores", url: "/admin/stores", icon: Store01Icon },
      { title: "Domains", url: "/admin/domains", icon: GlobeIcon },
      { title: "Accounts", url: "/admin/users", icon: UserIcon },
    ],
  },
  {
    label: "Operations",
    items: [
      { title: "Jobs", url: "/admin/jobs", icon: RefreshIcon },
      { title: "Payments", url: "/admin/payments", icon: ReceiptTextIcon },
      { title: "Audit", url: "/admin/audit", icon: Clock01Icon },
    ],
  },
  {
    label: "Commercial",
    items: [
      { title: "Plans", url: "/admin/plans", icon: Coins01Icon },
      {
        title: "Subscriptions",
        url: "/admin/subscriptions",
        icon: Invoice01Icon,
      },
      { title: "Marketplace", url: "/admin/marketplace", icon: ShoppingBag01Icon },
    ],
  },
]

/** The sidebar-07 block's shell, wired to the operator's own routes. */
export function AdminSidebar({
  email,
  ...props
}: { email: string } & ComponentProps<typeof Sidebar>) {
  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link href="/admin">
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  <HugeiconsIcon
                    icon={Shield01Icon}
                    className="size-4"
                    strokeWidth={2}
                  />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">Bikry</span>
                  <span className="truncate text-xs text-sidebar-foreground/60">
                    Operator console
                  </span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <AdminNavMain groups={NAV_GROUPS} />
      </SidebarContent>

      <SidebarFooter>
        <AdminNavUser email={email} />
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  )
}
