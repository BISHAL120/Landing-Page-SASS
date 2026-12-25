import Link from "next/link"

import {
  CONFIRMATION_FILTERS,
} from "@/components/orderops/order-confirmation-badge"
import { CallQueueList } from "@/components/orderops/call-queue-list"
import { formatNumber } from "@/lib/format"
import {
  getDuplicateFlagsForOrders,
  listCallQueue,
} from "@/lib/orderops/queries"
import {
  isOrderConfirmationState,
  type OrderConfirmationState,
} from "@/lib/orderops/workflow"
import { hasPermission } from "@/lib/permissions"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { cn } from "@/lib/utils"

const Page = async ({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>
  searchParams: Promise<{ state?: string }>
}) => {
  const { workspaceSlug } = await params
  const { state } = await searchParams
  const { membership, workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "order.view"
  )

  const parsedState: OrderConfirmationState | undefined =
    isOrderConfirmationState(state) ? state : undefined
  const isAll = state === "ALL"
  // Default to the actionable queue when no filter is chosen.
  const queueState: OrderConfirmationState | undefined = isAll
    ? undefined
    : parsedState ?? "PENDING_CALL"

  const orders = await listCallQueue(workspace.id, queueState)
  const duplicateFlags = await getDuplicateFlagsForOrders(
    workspace.id,
    orders.map((order) => order.id)
  )
  const canManage = hasPermission(membership.role, "order.manage")
  const base = `/dashboard/${workspaceSlug}/call-queue`

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Call queue
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-white/50">
            Confirm orders by phone before dispatch. Filter by confirmation
            state, log each call attempt with who called and when, and bulk
            confirm selected orders.
          </p>
        </div>

        <Link
          href={`/dashboard/${workspaceSlug}/orders`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          All orders &rarr;
        </Link>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {CONFIRMATION_FILTERS.map((filter) => {
          const active =
            filter.value === "ALL"
              ? isAll
              : !isAll && queueState === filter.value

          const href =
            filter.value === "ALL"
              ? `${base}?state=ALL`
              : `${base}?state=${filter.value}`

          return (
            <Link
              key={filter.value}
              href={href}
              aria-current={active ? "true" : undefined}
              className={cn(
                "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                active
                  ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                  : "border-white/10 text-white/50 hover:bg-white/5 hover:text-white"
              )}
            >
              {filter.label}
            </Link>
          )
        })}
      </div>

      <p className="text-xs text-white/40">
        {formatNumber(orders.length)} {orders.length === 1 ? "order" : "orders"}{" "}
        {isAll
          ? "in this workspace."
          : `in the ${CONFIRMATION_FILTERS.find((filter) => filter.value === queueState)?.label.toLowerCase() ?? "selected"} queue.`}
      </p>

      <CallQueueList
        workspaceSlug={workspaceSlug}
        orders={orders}
        duplicateFlags={duplicateFlags}
        canManage={canManage}
      />
    </div>
  )
}

export default Page
