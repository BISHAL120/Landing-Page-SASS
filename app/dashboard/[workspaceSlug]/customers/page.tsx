import Link from "next/link"

import { Button } from "@/components/ui/button"
import { listCustomers, LIST_PAGE_SIZE } from "@/lib/commerce/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { normalizeBdPhone } from "@/lib/locale/bd"
import { listCustomerPhoneHistories } from "@/lib/orderops/queries"
import { formatPrice } from "@/lib/stores/schema"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * The customer list.
 *
 * Scoped to the workspace, which is the whole point of the table: the same person
 * buying from two merchants is two customers, and neither may learn about the
 * other (requirement 17).
 *
 * Search is a plain GET form rather than a client component. It works without
 * JavaScript, it puts the query in the URL so a result can be linked to, and the
 * matching happens in the database instead of over a fetched page.
 */

const Page = async ({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>
  searchParams: Promise<{ q?: string; offset?: string }>
}) => {
  const { workspaceSlug } = await params
  const { q, offset } = await searchParams

  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "customer.view"
  )

  const search = typeof q === "string" ? q.trim() : ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { customers, total } = await listCustomers(workspace.id, {
    search: search || undefined,
    offset: pageOffset,
  })
  const phoneHistories = await listCustomerPhoneHistories(
    workspace.id,
    customers.map((customer) => customer.phone)
  )

  const base = `/dashboard/${workspaceSlug}/customers`
  const pageHref = (next: { offset?: number }) => {
    const query = new URLSearchParams()

    if (search) query.set("q", search)
    if (next.offset) query.set("offset", String(next.offset))

    const suffix = query.toString()

    return suffix ? `${base}?${suffix}` : base
  }

  const first = total === 0 ? 0 : pageOffset + 1
  const last = Math.min(pageOffset + LIST_PAGE_SIZE, total)

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Customers
          </h1>
          <p className="mt-1 text-sm text-white/50">
            {total === 0
              ? "No customers yet."
              : `${formatNumber(total)} ${
                  total === 1 ? "customer" : "customers"
                } in this workspace.`}
          </p>
        </div>

        <form method="get" className="flex items-center gap-2">
          <input
            type="search"
            name="q"
            defaultValue={search}
            placeholder="Search by email or phone"
            aria-label="Search customers by email or phone"
            className="h-9 w-56 rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-3 focus-visible:ring-[#FF5C00]/30 focus-visible:outline-none"
          />
          <Button
            type="submit"
            variant="outline"
            className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
          >
            Search
          </Button>
        </form>
      </div>

      {customers.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            {search ? "No matching customers" : "No customers yet"}
          </h2>
          <p className="mx-auto max-w-md text-sm text-white/50">
            {search
              ? "Try a different email address, or clear the search."
              : "A customer record is created the first time somebody checks out."}
          </p>
          {search && (
            <Button
              asChild
              variant="outline"
              className="mt-1 h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
            >
              <Link href={base}>Show all customers</Link>
            </Button>
          )}
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {customers.map((customer) => {
            const phoneKey = normalizeBdPhone(customer.phone ?? "")
            const phoneHistory = phoneKey ? phoneHistories[phoneKey] : undefined

            return (
              <li key={customer.id}>
                <Link
                  href={`${base}/${customer.id}`}
                  className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.03]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm text-white/85">
                      {customer.name ?? "No name given"}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-white/45">
                      {customer.email}
                      {customer.phone && ` · ${customer.phone}`}
                    </p>
                    {customer.phone && (
                      <p className="mt-0.5 truncate text-xs text-white/40">
                        {phoneHistory
                          ? `Phone history: ${phoneHistory.totalOrders} ${
                              phoneHistory.totalOrders === 1 ? "order" : "orders"
                            } · ${phoneHistory.deliveredCount} delivered · ${
                              phoneHistory.returnedCount
                            } returned · spent ${formatPrice(
                              phoneHistory.totalSpentMinor,
                              "BDT"
                            )}`
                          : "Phone history: no past orders yet"}
                      </p>
                    )}
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="text-sm text-white/70">
                      {customer.orderCount === 0
                        ? "No orders"
                        : `${customer.orderCount} ${
                            customer.orderCount === 1 ? "order" : "orders"
                          }`}
                    </p>
                    <p className="mt-0.5 text-xs text-white/40">
                      {customer.lastOrderAt
                        ? `Last ${formatDate(customer.lastOrderAt)}`
                        : `Added ${formatDate(customer.createdAt)}`}
                    </p>
                  </div>
                </Link>
              </li>
            )
          })}
        </ul>
      )}

      {total > LIST_PAGE_SIZE && (
        <div className="flex items-center justify-between gap-4">
          <p className="text-xs text-white/40">
            Showing {first}–{last} of {formatNumber(total)}
          </p>

          <div className="flex items-center gap-2">
            {pageOffset > 0 && (
              <Button
                asChild
                variant="outline"
                className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
              >
                <Link
                  href={pageHref({ offset: Math.max(0, pageOffset - LIST_PAGE_SIZE) })}
                >
                  Newer
                </Link>
              </Button>
            )}

            {last < total && (
              <Button
                asChild
                variant="outline"
                className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
              >
                <Link href={pageHref({ offset: pageOffset + LIST_PAGE_SIZE })}>
                  Older
                </Link>
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default Page
