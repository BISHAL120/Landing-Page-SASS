import Link from "next/link"

import {
  ORDER_FILTERS,
  ORDER_STATUS_LABELS,
  OrderStatusBadge,
} from "@/components/commerce/order-status-badge"
import { Button } from "@/components/ui/button"
import {
  getCommerceSummary,
  listOrders,
  LIST_PAGE_SIZE,
  type OrderStatus,
} from "@/lib/commerce/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { cn } from "@/lib/utils"

/**
 * The order list.
 *
 * Reached by any member with order.view, which includes STAFF: reading orders is
 * the job of somebody packing them, and the permission catalogue separates that
 * from changing one (order.manage).
 */

function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === "string" && value in ORDER_STATUS_LABELS
}

const Page = async ({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>
  searchParams: Promise<{ status?: string; offset?: string }>
}) => {
  const { workspaceSlug } = await params
  const { status, offset } = await searchParams

  const { workspace } = await requireWorkspaceBySlug(workspaceSlug, "order.view")

  const activeStatus = isOrderStatus(status) ? status : undefined
  // Clamped at zero: a negative offset would be sent to the database as a
  // negative range and rejected.
  const pageOffset = Math.max(0, Number(offset) || 0)

  const [{ orders, total }, commerce] = await Promise.all([
    listOrders(workspace.id, { status: activeStatus, offset: pageOffset }),
    getCommerceSummary(workspace.id),
  ])

  const base = `/dashboard/${workspaceSlug}/orders`
  const href = (next: { status?: string; offset?: number }) => {
    const query = new URLSearchParams()

    const nextStatus = next.status ?? activeStatus
    if (nextStatus) {
      query.set("status", nextStatus)
    }

    if (next.offset) {
      query.set("offset", String(next.offset))
    }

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
            Orders
          </h1>
          <p className="mt-1 text-sm text-white/50">
            {total === 0
              ? "No orders yet."
              : `${formatNumber(total)} ${
                  total === 1 ? "order" : "orders"
                } in this workspace.`}
          </p>
        </div>
      </div>

      {commerce.ordersWithheld > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3">
          <p className="text-sm text-white/75">
            <span className="font-medium text-amber-300">
              {formatNumber(commerce.ordersWithheld)}{" "}
              {commerce.ordersWithheld === 1 ? "order is" : "orders are"} past your
              plan&rsquo;s limit.
            </span>{" "}
            The sales went through &mdash; their details are held until you upgrade.
          </p>

          <Link
            href={`/dashboard/${workspaceSlug}/billing`}
            className="shrink-0 text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            See plans
          </Link>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {ORDER_FILTERS.map((filter) => {
          const isActive =
            filter.value === "ALL" ? !activeStatus : activeStatus === filter.value

          return (
            <Link
              key={filter.value}
              href={href({
                status: filter.value === "ALL" ? undefined : filter.value,
                // Any change of filter starts a new list, so the old offset
                // would land the merchant in the middle of a different set.
                offset: 0,
              })}
              aria-current={isActive ? "true" : undefined}
              className={cn(
                "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                isActive
                  ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                  : "border-white/10 text-white/50 hover:bg-white/5 hover:text-white"
              )}
            >
              {filter.label}
            </Link>
          )
        })}
      </div>

      {orders.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            {activeStatus ? "Nothing with that status" : "No orders yet"}
          </h2>
          <p className="mx-auto max-w-md text-sm text-white/50">
            {activeStatus
              ? "Try another filter, or clear it to see every order."
              : "Orders appear here as shoppers check out on a published storefront."}
          </p>
          {activeStatus && (
            <Button
              asChild
              variant="outline"
              className="mt-1 h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
            >
              <Link href={base}>Show all orders</Link>
            </Button>
          )}
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {orders.map((order) => (
            <li key={order.id}>
              <Link
                href={`${base}/${order.id}`}
                className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.03]"
              >
                <div className="min-w-0">
                  <p className="flex items-center gap-2 font-mono text-xs text-white/70">
                    {order.publicId}
                  </p>
                  <p className="mt-1 truncate text-sm text-white/85">
                    {order.customerName ?? order.customerEmail}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-white/40">
                    {order.storeName || "Store"} · {formatDate(order.createdAt)}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-4">
                  <OrderStatusBadge status={order.status} />
                  <span className="w-24 text-right text-sm font-medium text-white">
                    {formatPrice(order.totalMinor, order.currency)}
                  </span>
                </div>
              </Link>
            </li>
          ))}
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
                  href={href({
                    offset: Math.max(0, pageOffset - LIST_PAGE_SIZE),
                  })}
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
                <Link href={href({ offset: pageOffset + LIST_PAGE_SIZE })}>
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
