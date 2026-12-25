import Link from "next/link"
import { notFound } from "next/navigation"

import { CustomerNotes } from "@/components/commerce/customer-notes"
import { OrderStatusBadge } from "@/components/commerce/order-status-badge"
import { getCustomerDetail } from "@/lib/commerce/queries"
import { formatDate, formatDateTime } from "@/lib/format"
import { getPhoneHistory } from "@/lib/orderops/queries"
import { hasPermission } from "@/lib/permissions"
import { formatPrice } from "@/lib/stores/schema"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * One customer, and everything they have bought from this workspace.
 *
 * Scoped by workspace in the query rather than filtered after the fact, so a
 * customer id from another workspace returns nothing at all.
 */

const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string; customerId: string }>
}) => {
  const { workspaceSlug, customerId } = await params

  const { membership, workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "customer.view"
  )

  // The RLS policy on `customers` allows an ADMIN; the catalogue has no
  // customer.manage, so this is the same threshold said out loud.
  const canEditNotes = hasPermission(membership.role, "order.manage")

  const detail = await getCustomerDetail(workspace.id, customerId)

  if (!detail) {
    notFound()
  }

  const { customer, orders } = detail
  const phoneHistory = customer.phone
    ? await getPhoneHistory(workspace.id, customer.phone)
    : null

  const paidOrders = orders.filter((order) => order.paidAt !== null)

  // Grouped by currency rather than summed together: a workspace can hold stores
  // in more than one, and adding those figures would produce a number that means
  // nothing.
  const spendByCurrency = new Map<string, number>()

  for (const order of paidOrders) {
    spendByCurrency.set(
      order.currency,
      (spendByCurrency.get(order.currency) ?? 0) + order.totalMinor
    )
  }

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href={`/dashboard/${workspaceSlug}/customers`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          &larr; Back to customers
        </Link>

        <h1 className="mt-4 font-heading text-2xl font-semibold tracking-tight text-white">
          {customer.name ?? "No name given"}
        </h1>
        <p className="mt-1 text-sm text-white/50">
          <a
            href={`mailto:${customer.email}`}
            className="text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            {customer.email}
          </a>
          {customer.phone && ` · ${customer.phone}`}
        </p>
      </div>

      <div className="grid gap-8 lg:grid-cols-3">
        <div className="flex flex-col gap-8">
          <section className="flex flex-col gap-3">
            <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
              Summary
            </h2>
            <div className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-sm text-white/50">Orders</span>
                <span className="text-sm text-white/80">{orders.length}</span>
              </div>
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-sm text-white/50">Paid</span>
                <span className="text-sm text-white/80">
                  {paidOrders.length}
                </span>
              </div>
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-sm text-white/50">Since</span>
                <span className="text-sm text-white/80">
                  {formatDate(customer.created_at)}
                </span>
              </div>
              {[...spendByCurrency].map(([currency, amount]) => (
                <div
                  key={currency}
                  className="flex items-center justify-between px-4 py-3"
                >
                  <span className="text-sm text-white/50">
                    Spent ({currency})
                  </span>
                  <span className="text-sm font-medium text-white">
                    {formatPrice(amount, currency)}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {phoneHistory && (
            <section className="flex flex-col gap-3">
              <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
                Phone history
              </h2>
              <div className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-sm text-white/50">Past orders</span>
                  <span className="text-sm text-white/80">
                    {phoneHistory.summary.totalOrders}
                  </span>
                </div>
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-sm text-white/50">Delivered</span>
                  <span className="text-sm text-emerald-300">
                    {phoneHistory.summary.deliveredCount}
                  </span>
                </div>
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-sm text-white/50">Returned</span>
                  <span className="text-sm text-amber-300">
                    {phoneHistory.summary.returnedCount}
                  </span>
                </div>
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-sm text-white/50">Total spent</span>
                  <span className="text-sm font-medium text-white">
                    {formatPrice(phoneHistory.summary.totalSpentMinor, "BDT")}
                  </span>
                </div>
              </div>
            </section>
          )}

          <section className="flex flex-col gap-3">
            <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
              Internal notes
            </h2>
            <div className="rounded-xl border border-white/10 bg-[#121212] px-4 py-3">
              {canEditNotes ? (
                <CustomerNotes
                  workspaceId={workspace.id}
                  customerId={customer.id}
                  notes={customer.notes}
                />
              ) : customer.notes ? (
                <p className="text-sm whitespace-pre-wrap text-white/70">
                  {customer.notes}
                </p>
              ) : (
                <p className="text-sm text-white/35">
                  No notes yet. Notes are only ever seen by your team.
                </p>
              )}
            </div>
          </section>
        </div>

        <div className="flex flex-col gap-3 lg:col-span-2">
          <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
            Order history
          </h2>

          {orders.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/15 px-4 py-6 text-sm text-white/50">
              This customer has no orders in this workspace.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
              {orders.map((order) => (
                <li key={order.id}>
                  <Link
                    href={`/dashboard/${workspaceSlug}/orders/${order.id}`}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.03]"
                  >
                    <div className="min-w-0">
                      <p className="font-mono text-xs text-white/70">
                        {order.publicId}
                      </p>
                      <p className="mt-1 truncate text-xs text-white/40">
                        {order.storeName || "Store"} ·{" "}
                        {formatDateTime(order.createdAt)}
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
        </div>
      </div>
    </div>
  )
}

export default Page
