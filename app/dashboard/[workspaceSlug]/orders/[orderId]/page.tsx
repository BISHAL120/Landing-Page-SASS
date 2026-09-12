import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { UserGroupIcon, Store01Icon } from "@hugeicons/core-free-icons"
import { notFound } from "next/navigation"

import { OrderFulfillmentControls } from "@/components/commerce/order-fulfillment-controls"
import { OrderRefundControls } from "@/components/commerce/order-refund-controls"
import {
  ORDER_STATUS_LABELS,
  OrderStatusBadge,
  PAYMENT_ATTEMPT_LABELS,
} from "@/components/commerce/order-status-badge"
import { Button } from "@/components/ui/button"
import { getOrderDetail, isOrderWithheld } from "@/lib/commerce/queries"
import { formatDateTime } from "@/lib/format"
import { hasPermission } from "@/lib/permissions"
import { formatPrice } from "@/lib/stores/schema"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

/**
 * One order.
 *
 * Everything is read from the order rather than from the product or the customer
 * record: an order is a historical document, and a page that showed the product's
 * current price or the customer's current name would describe something that was
 * never agreed to (requirement 15.3).
 */

function Section({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
        {title}
      </h2>
      {children}
    </section>
  )
}

const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string; orderId: string }>
}) => {
  const { workspaceSlug, orderId } = await params

  const { membership, workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "order.view"
  )

  const detail = await getOrderDetail(workspace.id, orderId)

  if (!detail) {
    // RLS hides a withheld order, so "nothing came back" covers two very
    // different things. Asking which one it is turns a 404 into an explanation.
    if (await isOrderWithheld(orderId)) {
      return <WithheldOrder workspaceSlug={workspaceSlug} />
    }

    notFound()
  }

  const { order, items, history, attempts, refunds, customer, store } = detail
  const canManage = hasPermission(membership.role, "order.manage")
  const base = `/dashboard/${workspaceSlug}/orders`

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href={base}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          &larr; Back to orders
        </Link>

        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-mono text-xl font-semibold tracking-tight text-white">
              {order.public_id}
            </h1>
            <p className="mt-1 text-sm text-white/50">
              Placed {formatDateTime(order.created_at)}
              {order.paid_at && ` · Paid ${formatDateTime(order.paid_at)}`}
            </p>
          </div>

          <div className="flex items-center gap-3">
            <OrderStatusBadge status={order.status} />
            <span className="text-lg font-semibold text-white">
              {formatPrice(order.total_minor, order.currency)}
            </span>
          </div>
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-3">
        <div className="flex flex-col gap-8 lg:col-span-2">
          <Section title="Items">
            <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
              {items.map((item) => (
                <li
                  key={item.id}
                  className="flex items-start justify-between gap-4 px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm text-white/85">
                      {item.title}
                    </p>
                    <p className="mt-0.5 text-xs text-white/40">
                      {item.variant_label ? `${item.variant_label} · ` : ""}
                      {item.quantity} ×{" "}
                      {formatPrice(item.unit_price_minor, item.currency)}
                    </p>
                  </div>
                  <p className="shrink-0 text-sm text-white/70">
                    {formatPrice(item.line_total_minor, item.currency)}
                  </p>
                </li>
              ))}

              <li className="flex items-baseline justify-between px-4 py-3">
                <span className="text-sm text-white/50">Subtotal</span>
                <span className="text-sm text-white/70">
                  {formatPrice(order.subtotal_minor, order.currency)}
                </span>
              </li>
              <li className="flex items-baseline justify-between px-4 py-3">
                <span className="text-sm font-medium text-white">Total</span>
                <span className="text-base font-semibold text-white">
                  {formatPrice(order.total_minor, order.currency)}
                </span>
              </li>
            </ul>
          </Section>

          {order.customer_notes && (
            <Section title="Notes from the shopper">
              <p className="rounded-xl border border-white/10 bg-[#121212] px-4 py-3 text-sm whitespace-pre-wrap text-white/70">
                {order.customer_notes}
              </p>
            </Section>
          )}

          <Section title="History">
            <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
              {history.map((entry) => (
                <li key={entry.id} className="flex flex-col gap-1 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2 text-sm text-white/80">
                    {entry.from_status ? (
                      <>
                        <span className="text-white/50">
                          {ORDER_STATUS_LABELS[entry.from_status]}
                        </span>
                        <span className="text-white/30">&rarr;</span>
                      </>
                    ) : (
                      <span className="text-white/30">Created &rarr;</span>
                    )}
                    <span>{ORDER_STATUS_LABELS[entry.to_status]}</span>
                  </div>
                  <p className="text-xs text-white/40">
                    {formatDateTime(entry.created_at)}
                    {entry.reason && ` · ${entry.reason}`}
                  </p>
                </li>
              ))}
            </ul>
          </Section>

          {attempts.length > 0 && (
            <Section title="Payment attempts">
              <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
                {attempts.map((attempt) => (
                  <li
                    key={attempt.id}
                    className="flex items-center justify-between gap-4 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm text-white/80">
                        {attempt.provider_key}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-xs text-white/35">
                        {attempt.provider_reference ?? "no reference yet"}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm text-white/70">
                        {formatPrice(attempt.amount_minor, attempt.currency)}
                      </p>
                      <p className="mt-0.5 text-xs text-white/40">
                        {PAYMENT_ATTEMPT_LABELS[attempt.status]}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>

        <div className="flex flex-col gap-8">
          <Section title="Customer">
            <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
              <div className="flex items-center gap-2.5">
                <HugeiconsIcon
                  icon={UserGroupIcon}
                  className="size-4 shrink-0 text-white/40"
                />
                <div className="min-w-0">
                  {/* As given at checkout, which may differ from the customer
                      record if it was edited later. */}
                  <p className="truncate text-sm text-white/85">
                    {order.customer_name ?? "No name given"}
                  </p>
                  <a
                    href={`mailto:${order.customer_email}`}
                    className="block truncate text-xs text-[#FF5C00] transition-opacity hover:opacity-80"
                  >
                    {order.customer_email}
                  </a>
                  {order.customer_phone && (
                    <p className="mt-0.5 truncate text-xs text-white/40">
                      {order.customer_phone}
                    </p>
                  )}
                </div>
              </div>

              {customer ? (
                <Button
                  asChild
                  variant="outline"
                  className="mt-4 h-9 w-full rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
                >
                  <Link
                    href={`/dashboard/${workspaceSlug}/customers/${customer.id}`}
                  >
                    View customer
                  </Link>
                </Button>
              ) : (
                <p className="mt-4 text-xs text-white/35">
                  This customer&rsquo;s record has been removed. The order keeps
                  its own copy of the details.
                </p>
              )}
            </div>
          </Section>

          {store && (
            <Section title="Store">
              <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
                <div className="flex items-center gap-2.5">
                  <HugeiconsIcon
                    icon={Store01Icon}
                    className="size-4 shrink-0 text-white/40"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm text-white/85">
                      {store.name}
                    </p>
                    <p className="truncate text-xs text-white/40">
                      {store.subdomain}
                    </p>
                  </div>
                </div>

                <Button
                  asChild
                  variant="outline"
                  className="mt-4 h-9 w-full rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
                >
                  <Link
                    href={`/dashboard/${workspaceSlug}/stores/${store.id}`}
                  >
                    View store
                  </Link>
                </Button>
              </div>
            </Section>
          )}

          <Section title="Refund">
            <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
              {canManage ? (
                <OrderRefundControls
                  workspaceId={workspace.id}
                  orderId={order.id}
                  status={order.status}
                  currency={order.currency}
                  totalMinor={order.total_minor}
                  refunds={refunds}
                />
              ) : (
                <p className="text-sm text-white/40">
                  Your role can see this order but not refund it.
                </p>
              )}
            </div>
          </Section>

          <Section title="Fulfilment">
            <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
              {canManage ? (
                <OrderFulfillmentControls
                  workspaceId={workspace.id}
                  orderId={order.id}
                  status={order.status}
                />
              ) : (
                <p className="text-sm text-white/40">
                  Your role can see this order but not change it.
                </p>
              )}
            </div>
          </Section>
        </div>
      </div>
    </div>
  )
}

export default Page

/**
 * What a merchant sees for an order past their plan's limit.
 *
 * Deliberately says an order exists and nothing about it: not the customer, not
 * the amount, not the status. The count is the upgrade prompt, and this page is
 * what a merchant reaches by following one of those orders from a link.
 */
function WithheldOrder({ workspaceSlug }: { workspaceSlug: string }) {
  return (
    <div className="flex flex-col gap-6">
      <Link
        href={`/dashboard/${workspaceSlug}/orders`}
        className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
      >
        &larr; Back to orders
      </Link>

      <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-6">
        <h1 className="font-heading text-xl font-semibold tracking-tight text-white">
          This order is past your plan&rsquo;s limit
        </h1>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-white/60">
          The order was placed and the shopper has been taken care of &mdash; you
          can see that it happened, but its details are held until your plan
          covers it. Moving to a higher plan reveals it immediately, including
          orders already placed this month.
        </p>

        <Link
          href={`/dashboard/${workspaceSlug}/billing`}
          className="mt-4 inline-flex h-10 items-center rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A]"
        >
          See plans
        </Link>
      </div>
    </div>
  )
}
