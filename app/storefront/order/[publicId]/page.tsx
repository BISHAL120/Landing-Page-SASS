import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { Tick02Icon } from "@hugeicons/core-free-icons"
import { notFound } from "next/navigation"

import { StorefrontMetaPurchase } from "@/components/storefront/meta-pixel"
import {
  COD_ADVANCE_STATUS_LABELS,
  COD_ZONE_LABELS,
} from "@/lib/commerce/cod"
import { formatPrice } from "@/lib/stores/schema"
import { currentStorefrontHost } from "@/lib/storefront/current-host"
import { getStorefrontOrderFromDb } from "@/lib/commerce/repository"
import { withServiceTransaction } from "@/lib/db/tenant"
import { resolveStorefront } from "@/lib/storefront/resolve"

/**
 * Where a shopper lands after paying.
 *
 * Served on the merchant's own hostname, so the shopper never leaves the store
 * they bought from. The order is looked up by its opaque public id *and* scoped
 * to the store this hostname resolves to: without that scoping, an order id from
 * one storefront could be read on another.
 *
 * The page deliberately shows nothing personal. The public id is unguessable, but
 * a link to this page ends up in browser history and chat messages, and the
 * shopper's email address and phone number are not needed to answer "did my
 * order go through?".
 */

const STATUS_COPY: Record<string, { title: string; body: string }> = {
  PENDING_PAYMENT: {
    title: "Waiting for payment",
    body: "Your order has not been paid yet. If you completed a payment, this page will update shortly.",
  },
  PENDING_CONFIRMATION: {
    title: "Order placed",
    body: "The store will confirm your cash on delivery order shortly.",
  },
  PAID: {
    title: "Payment received",
    body: "Thank you. The store has your order and will be in touch about delivery.",
  },
  PROCESSING: {
    title: "Being prepared",
    body: "The store has your order and is getting it ready.",
  },
  COMPLETED: {
    title: "Completed",
    body: "This order has been fulfilled. Thank you.",
  },
  FAILED: {
    title: "Payment failed",
    body: "The payment did not go through and you have not been charged.",
  },
  CANCELLED: {
    title: "Order cancelled",
    body: "This order was cancelled and you have not been charged.",
  },
  REFUND_PENDING: {
    title: "Refund in progress",
    body: "A refund has been started for this order.",
  },
  REFUNDED: {
    title: "Refunded",
    body: "This order has been refunded.",
  },
}

const Page = async ({ params }: { params: Promise<{ publicId: string }> }) => {
  const { publicId } = await params

  const resolved = await resolveStorefront(await currentStorefrontHost())

  if (!resolved) {
    notFound()
  }

  // Scoped to the store this hostname serves. An order belongs to exactly one
  // store, and a link to it must not work anywhere else.
  const order = await withServiceTransaction((client) =>
    getStorefrontOrderFromDb(client, resolved.storeId, publicId)
  ).catch(() => null)

  if (!order) {
    notFound()
  }

  const copy = STATUS_COPY[order.status] ?? {
    title: "Order received",
    body: "The store has your order.",
  }

  const isPaid = order.status === "PAID" || order.status === "PROCESSING" || order.status === "COMPLETED"

  return (
    <main className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-16 text-white">
      {/* The browser half of the Purchase. The server sent the authoritative
          copy from the verified payment; the shared event id is what makes Meta
          count one conversion rather than two. */}
      {isPaid && resolved.conversion.pixelId && (
        <StorefrontMetaPurchase
          pixelId={resolved.conversion.pixelId}
          consentMode={resolved.conversion.consentMode}
          eventId={`purchase:${order.public_id}`}
          valueMinor={order.total_minor}
          currency={order.currency}
        />
      )}
      <div className="w-full max-w-lg">
        <div className="rounded-2xl border border-white/10 bg-[#121212] p-8">
          {isPaid && (
            <span className="mb-5 flex size-12 items-center justify-center rounded-full border border-emerald-500/40 bg-emerald-500/10">
              <HugeiconsIcon
                icon={Tick02Icon}
                className="size-6 text-emerald-400"
              />
            </span>
          )}

          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            {copy.title}
          </h1>

          <p className="mt-2 text-sm leading-relaxed text-white/55">
            {copy.body}
          </p>

          <div className="mt-6 flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10">
            {order.order_items.map((item, index) => (
              <div
                key={index}
                className="flex items-start justify-between gap-4 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-white/85">
                    {item.title}
                  </p>
                  <p className="mt-0.5 text-xs text-white/40">
                    {item.variant_label ? `${item.variant_label} · ` : ""}
                    Quantity {item.quantity}
                  </p>
                </div>
                <p className="shrink-0 text-sm text-white/70">
                  {formatPrice(item.line_total_minor, order.currency)}
                </p>
              </div>
            ))}

            {order.payment_method === "cod" && (
              <>
                <div className="flex items-baseline justify-between px-4 py-3">
                  <span className="text-sm text-white/50">
                    Delivery
                    {order.delivery_zone
                      ? ` (${COD_ZONE_LABELS[order.delivery_zone]})`
                      : ""}
                  </span>
                  <span className="text-sm text-white/70">
                    {formatPrice(
                      order.delivery_charge_minor,
                      order.currency
                    )}
                  </span>
                </div>
                {order.advance_minor > 0 && (
                  <div className="flex items-baseline justify-between px-4 py-3">
                    <span className="text-sm text-white/50">
                      Advance ({COD_ADVANCE_STATUS_LABELS[order.advance_status]})
                    </span>
                    <span className="text-sm text-white/70">
                      - {formatPrice(order.advance_minor, order.currency)}
                    </span>
                  </div>
                )}
              </>
            )}
            {order.discount_minor > 0 && (
              <div className="flex items-baseline justify-between px-4 py-3">
                <span className="text-sm text-white/50">
                  Discount
                  {order.coupon_code && ` (${order.coupon_code})`}
                </span>
                <span className="text-sm text-emerald-400">
                  −{formatPrice(order.discount_minor, order.currency)}
                </span>
              </div>
            )}

            <div className="flex items-baseline justify-between px-4 py-3">
              <span className="text-sm text-white/50">Total</span>
              <span className="text-base font-semibold">
                {formatPrice(order.total_minor, order.currency)}
              </span>
            </div>

            {order.payment_method === "cod" && (
              <div className="flex items-baseline justify-between px-4 py-3">
                <span className="text-sm text-white/50">
                  {order.advance_status === "PENDING"
                    ? "Due (advance pending)"
                    : "Due on delivery"}
                </span>
                <span className="text-base font-semibold">
                  {formatPrice(order.amount_due_minor, order.currency)}
                </span>
              </div>
            )}
          </div>

          <p className="mt-4 font-mono text-xs text-white/30">
            Order {order.public_id}
          </p>
        </div>

        <p className="mt-6 text-center text-xs text-white/35">
          {resolved.data.storeName}
          {resolved.data.settings.contactEmail && (
            <>
              {" · "}
              <a
                href={`mailto:${resolved.data.settings.contactEmail}`}
                className="transition-colors hover:text-white/60"
              >
                {resolved.data.settings.contactEmail}
              </a>
            </>
          )}
        </p>

        <p className="mt-3 text-center text-xs text-white/25">
          <Link href="/" className="transition-colors hover:text-white/50">
            Back to the store
          </Link>
        </p>
      </div>
    </main>
  )
}

export default Page
