import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { UserGroupIcon, Store01Icon } from "@hugeicons/core-free-icons"
import { notFound } from "next/navigation"

import { OrderCodAdvanceControls } from "@/components/commerce/order-cod-advance-controls"
import { OrderCourierControls } from "@/components/commerce/order-courier-controls"
import { OrderFulfillmentControls } from "@/components/commerce/order-fulfillment-controls"
import { OrderRefundControls } from "@/components/commerce/order-refund-controls"
import {
  ORDER_STATUS_LABELS,
  OrderStatusBadge,
  PAYMENT_ATTEMPT_LABELS,
} from "@/components/commerce/order-status-badge"
import { DuplicateWarningBanner } from "@/components/orderops/duplicate-warning"
import { OrderConfirmationBadge } from "@/components/orderops/order-confirmation-badge"
import { OrderConfirmationControls } from "@/components/orderops/order-confirmation-controls"
import { RiskBadge } from "@/components/orderops/risk-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  COD_ADVANCE_STATUS_LABELS,
  COD_ZONE_LABELS,
} from "@/lib/commerce/cod"
import { getOrderDetail, isOrderWithheld } from "@/lib/commerce/queries"
import { computeOrderDueMinor } from "@/lib/courier/booking"
import { getOrderCourierState } from "@/lib/courier/queries"
import { formatDateTime } from "@/lib/format"
import {
  getDuplicateFlagForOrder,
  getPhoneHistory,
  getStorePhoneRisk,
  isPhoneBlocked,
  listOrderCallAttempts,
} from "@/lib/orderops/queries"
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
  const courierState = await getOrderCourierState(
    workspace.id,
    order.id,
    store?.id ?? null
  )
  const courierDueMinor = computeOrderDueMinor({
    status: order.status,
    paidAt: order.paid_at,
    totalMinor: order.total_minor,
  })
  const canManage = hasPermission(membership.role, "order.manage")
  const base = `/dashboard/${workspaceSlug}/orders`

  const [callAttempts, duplicateFlag, phoneHistory, riskResult, phoneBlocked] =
    await Promise.all([
      listOrderCallAttempts(workspace.id, order.id),
      getDuplicateFlagForOrder(workspace.id, order.id),
      getPhoneHistory(workspace.id, order.customer_phone),
      getStorePhoneRisk(workspace.id, order.store_id, order.customer_phone),
      isPhoneBlocked(workspace.id, order.store_id, order.customer_phone),
    ])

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

          <div className="flex flex-wrap items-center justify-end gap-2">
            <OrderConfirmationBadge state={order.confirmation_state} />
            <OrderStatusBadge status={order.status} />
            <span className="text-lg font-semibold text-white">
              {formatPrice(order.total_minor, order.currency)}
            </span>
          </div>
        </div>
      </div>

      <DuplicateWarningBanner
        workspaceSlug={workspaceSlug}
        flag={duplicateFlag}
      />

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
              {(order.payment_method === "cod" ||
                order.delivery_charge_minor > 0) && (
                <li className="flex items-baseline justify-between px-4 py-3">
                  <span className="text-sm text-white/50">
                    Delivery
                    {order.delivery_zone
                      ? ` (${COD_ZONE_LABELS[order.delivery_zone]})`
                      : ""}
                  </span>
                  <span className="text-sm text-white/70">
                    {formatPrice(order.delivery_charge_minor, order.currency)}
                  </span>
                </li>
              )}
              {order.advance_minor > 0 && (
                <li className="flex items-baseline justify-between px-4 py-3">
                  <span className="text-sm text-white/50">
                    Advance ({COD_ADVANCE_STATUS_LABELS[order.advance_status]})
                  </span>
                  <span className="text-sm text-white/70">
                    - {formatPrice(order.advance_minor, order.currency)}
                  </span>
                </li>
              )}
              {order.discount_minor > 0 && (
                <li className="flex items-baseline justify-between px-4 py-3">
                  <span className="text-sm text-white/50">
                    Discount
                    {order.coupon_code && ` (${order.coupon_code})`}
                  </span>
                  <span className="text-sm text-emerald-400">
                    −{formatPrice(order.discount_minor, order.currency)}
                  </span>
                </li>
              )}
              <li className="flex items-baseline justify-between px-4 py-3">
                <span className="text-sm font-medium text-white">Total</span>
                <span className="text-base font-semibold text-white">
                  {formatPrice(order.total_minor, order.currency)}
                </span>
              </li>
              {order.payment_method === "cod" && (
                <li className="flex items-baseline justify-between px-4 py-3">
                  <span className="text-sm text-white/50">
                    {order.advance_status === "PENDING"
                      ? "Due (advance pending)"
                      : "Due on delivery"}
                  </span>
                  <span className="text-sm font-medium text-white">
                    {formatPrice(
                      order.amount_due_minor ?? order.total_minor,
                      order.currency
                    )}
                  </span>
                </li>
              )}
            </ul>
          </Section>

          {order.customer_notes && (
            <Section title="Notes from the shopper">
              <p className="rounded-xl border border-white/10 bg-[#121212] px-4 py-3 text-sm whitespace-pre-wrap text-white/70">
                {order.customer_notes}
              </p>
            </Section>
          )}

          {order.payment_method === "cod" && (
            <Section title="Cash on delivery">
              <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-[#121212] p-4">
                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-white/40">Delivery area</dt>
                    <dd className="mt-0.5 text-white/80">
                      {order.delivery_zone
                        ? COD_ZONE_LABELS[order.delivery_zone]
                        : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-white/40">Delivery charge</dt>
                    <dd className="mt-0.5 text-white/80">
                      {formatPrice(
                        order.delivery_charge_minor,
                        order.currency
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-white/40">Advance</dt>
                    <dd className="mt-0.5 text-white/80">
                      {formatPrice(order.advance_minor, order.currency)} ·{" "}
                      {COD_ADVANCE_STATUS_LABELS[order.advance_status]}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-white/40">Due</dt>
                    <dd className="mt-0.5 font-medium text-white">
                      {formatPrice(
                        order.amount_due_minor ?? order.total_minor,
                        order.currency
                      )}
                    </dd>
                  </div>
                </dl>

                {order.delivery_address && (
                  <div>
                    <p className="text-xs text-white/40">Delivery address</p>
                    <p className="mt-1 text-sm whitespace-pre-wrap text-white/75">
                      {order.delivery_address}
                    </p>
                  </div>
                )}

                {(order.advance_trx_id || order.advance_sender) && (
                  <div className="flex flex-col gap-1 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-sm">
                    {order.advance_trx_id && (
                      <p className="text-white/70">
                        TrxID:{" "}
                        <span className="font-mono text-white/90">
                          {order.advance_trx_id}
                        </span>
                      </p>
                    )}
                    {order.advance_sender && (
                      <p className="text-white/70">
                        Sender: {order.advance_sender}
                      </p>
                    )}
                  </div>
                )}

                {order.advance_verified_at && (
                  <p className="text-xs text-white/40">
                    Advance verified {formatDateTime(order.advance_verified_at)}
                  </p>
                )}

                {order.advance_status === "PENDING" &&
                  (canManage ? (
                    <OrderCodAdvanceControls
                      workspaceId={workspace.id}
                      orderId={order.id}
                    />
                  ) : (
                    <p className="text-sm text-white/40">
                      Your role can see this order but not verify its advance.
                    </p>
                  ))}
              </div>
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

          <Section title="Customer history by phone">
            {order.customer_phone ? (
              <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-[#121212] p-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div>
                    <p className="text-xs text-white/40">Past orders</p>
                    <p className="mt-1 text-lg font-semibold text-white">
                      {phoneHistory.summary.totalOrders}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-white/40">Delivered</p>
                    <p className="mt-1 text-lg font-semibold text-emerald-300">
                      {phoneHistory.summary.deliveredCount}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-white/40">Returned</p>
                    <p className="mt-1 text-lg font-semibold text-amber-300">
                      {phoneHistory.summary.returnedCount}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-white/40">Total spent</p>
                    <p className="mt-1 text-lg font-semibold text-white">
                      {formatPrice(
                        phoneHistory.summary.totalSpentMinor,
                        order.currency
                      )}
                    </p>
                  </div>
                </div>

                {phoneHistory.orders.length > 0 && (
                  <ul className="flex flex-col divide-y divide-white/[0.06] border-t border-white/10 pt-2">
                    {phoneHistory.orders.slice(0, 5).map((entry) => (
                      <li key={entry.id}>
                        <Link
                          href={`/dashboard/${workspaceSlug}/orders/${entry.id}`}
                          className="flex items-center justify-between gap-3 py-1.5 text-xs text-white/60 transition-colors hover:text-white"
                        >
                          <span className="font-mono">{entry.publicId}</span>
                          <span className="truncate text-white/40">
                            {entry.storeName}
                          </span>
                          <span>
                            {formatPrice(entry.totalMinor, order.currency)}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <p className="rounded-xl border border-dashed border-white/15 px-4 py-6 text-sm text-white/45">
                This order has no phone number, so phone history is unavailable.
              </p>
            )}
          </Section>

          <Section title="Call attempts">
            {callAttempts.length === 0 ? (
              <p className="rounded-xl border border-dashed border-white/15 px-4 py-6 text-sm text-white/45">
                No calls logged yet.
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
                {callAttempts.map((attempt) => (
                  <li key={attempt.id} className="flex flex-col gap-1 px-4 py-3">
                    <p className="text-xs text-white/45">
                      <span className="font-medium text-white/75">
                        {attempt.callerLabel || "Team member"}
                      </span>{" "}
                      · {formatDateTime(attempt.createdAt)}
                    </p>
                    <p className="text-sm whitespace-pre-wrap text-white/75">
                      {attempt.note || "No note added."}
                    </p>
                  </li>
                ))}
              </ul>
            )}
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
          <Section title="Order confirmation">
            <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-[#121212] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <OrderConfirmationBadge state={order.confirmation_state} />
                {phoneBlocked && (
                  <Badge
                    variant="outline"
                    className="border-red-500/40 text-red-300"
                  >
                    Phone blocked at checkout
                  </Badge>
                )}
              </div>
              {order.confirmation_note && (
                <p className="text-xs whitespace-pre-wrap text-white/55">
                  {order.confirmation_note}
                </p>
              )}
              {order.confirmation_updated_at && (
                <p className="text-[11px] text-white/35">
                  Last updated {formatDateTime(order.confirmation_updated_at)}
                </p>
              )}
              <OrderConfirmationControls
                workspaceSlug={workspaceSlug}
                orderId={order.id}
                state={order.confirmation_state}
                canManage={canManage}
              />
              {phoneBlocked && canManage && store && (
                <Button
                  asChild
                  variant="outline"
                  className="h-8 w-fit rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
                >
                  <Link
                    href={`/dashboard/${workspaceSlug}/stores/${store.id}/blocked-phones`}
                  >
                    Manage blocked phones
                  </Link>
                </Button>
              )}
            </div>
          </Section>

          <Section title="Fraud risk · own-store history only">
            <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
              <RiskBadge assessment={riskResult.risk} />
            </div>
          </Section>

          <Section title="Documents">
            <div className="flex flex-col gap-2 rounded-xl border border-white/10 bg-[#121212] p-4">
              <Button
                asChild
                variant="outline"
                className="h-9 w-full rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
              >
                <Link
                  href={`/print/${workspaceSlug}/orders/${order.id}/invoice`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Printable invoice
                </Link>
              </Button>
              <Button
                asChild
                variant="outline"
                className="h-9 w-full rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
              >
                <Link
                  href={`/print/${workspaceSlug}/orders/${order.id}/packing-label`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Packing label
                </Link>
              </Button>
            </div>
          </Section>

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
                  advanceStatus={order.advance_status}
                />
              ) : (
                <p className="text-sm text-white/40">
                  Your role can see this order but not change it.
                </p>
              )}
            </div>
          </Section>

          <Section title="Courier">
            <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
              <OrderCourierControls
                workspaceSlug={workspaceSlug}
                storeId={store?.id ?? null}
                orderId={order.id}
                canManage={canManage}
                shipment={courierState.shipment}
                integrations={courierState.integrations}
                stateError={courierState.error}
                defaultAddress={order.customer_notes ?? ""}
                defaultPhone={order.customer_phone ?? ""}
                dueMinor={courierDueMinor}
                currency={order.currency}
              />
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
          href={`/billing/${workspaceSlug}`}
          className="mt-4 inline-flex h-10 items-center rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A]"
        >
          Billing
        </Link>
      </div>
    </div>
  )
}
