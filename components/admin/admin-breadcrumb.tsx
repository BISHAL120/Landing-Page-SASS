"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"

/**
 * The header trail.
 *
 * Detail pages are addressed by an opaque id, which is not a useful crumb, so
 * only the section is named — "Operator / Workspaces" rather than
 * "Operator / Workspaces / 3f9c…". It reads on the server the same for every
 * operator, and needs the path, which is why it is a small client component.
 */
const SECTION_LABELS: Record<string, string> = {
  workspaces: "Workspaces",
  tenants: "Tenants",
  stores: "Stores",
  domains: "Domains",
  users: "Accounts",
  jobs: "Jobs",
  payments: "Payments",
  reports: "Reports",
  audit: "Audit",
  plans: "Plans",
  subscriptions: "Subscriptions",
  marketplace: "Marketplace",
}

export function AdminBreadcrumb() {
  const pathname = usePathname()
  const section = pathname.split("/").filter(Boolean)[1]
  const label = section ? (SECTION_LABELS[section] ?? section) : "Overview"

  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem className="hidden md:block">
          <BreadcrumbLink asChild>
            <Link href="/admin">Operator</Link>
          </BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator className="hidden md:block" />
        <BreadcrumbItem>
          <BreadcrumbPage>{label}</BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  )
}
