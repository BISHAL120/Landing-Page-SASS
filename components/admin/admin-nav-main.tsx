"use client"

import type { ComponentProps } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"

export type AdminNavItem = {
  title: string
  url: string
  icon: ComponentProps<typeof HugeiconsIcon>["icon"]
}

export type AdminNavGroup = {
  label: string
  items: AdminNavItem[]
}

/**
 * A prefix match, so a detail page keeps its section highlighted.
 *
 * `/admin` is compared exactly: every admin path starts with it, so a prefix
 * match would light up Overview on every screen.
 */
function isActive(pathname: string, url: string): boolean {
  if (url === "/admin") {
    return pathname === "/admin"
  }

  return pathname === url || pathname.startsWith(`${url}/`)
}

/**
 * The sidebar's navigation.
 *
 * One group per concern rather than a single list, because "who is the tenant"
 * (workspaces, stores, accounts) and "what is the platform doing" (jobs, audit)
 * are different questions. Tooltips carry the label while the sidebar is
 * collapsed to icons.
 */
export function AdminNavMain({ groups }: { groups: AdminNavGroup[] }) {
  const pathname = usePathname()

  return (
    <>
      {groups.map((group) => (
        <SidebarGroup key={group.label}>
          <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
          <SidebarMenu>
            {group.items.map((item) => (
              <SidebarMenuItem key={item.url}>
                <SidebarMenuButton
                  asChild
                  isActive={isActive(pathname, item.url)}
                  tooltip={item.title}
                >
                  <Link href={item.url}>
                    <HugeiconsIcon icon={item.icon} strokeWidth={2} />
                    <span>{item.title}</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
      ))}
    </>
  )
}
