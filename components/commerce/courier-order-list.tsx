"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { CourierStatusBadge } from "@/components/commerce/courier-status-badge"
import { OrderStatusBadge } from "@/components/commerce/order-status-badge"
import { Button } from "@/components/ui/button"
import type { OrderSummary } from "@/lib/commerce/types"
import { bulkBookOrdersWithCourier } from "@/lib/courier/actions"
import {
  COURIER_PROVIDER_NAMES,
  courierTrackingUrl,
} from "@/lib/courier/registry"
import type { CourierShipmentView } from "@/lib/courier/repository"
import { isCourierShipmentRetryable } from "@/lib/courier/types"
import { formatDate } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"

const SELECTABLE_ORDER_STATUSES = new Set([
  "PENDING_PAYMENT",
  "PAID",
  "PROCESSING",
  "COMPLETED",
])

function isSelectable(
  order: OrderSummary,
  shipment: CourierShipmentView | undefined
): boolean {
  if (!SELECTABLE_ORDER_STATUSES.has(order.status)) return false
  if (!shipment) return true
  return isCourierShipmentRetryable(shipment)
}

/**
 * The order list rows with courier status, tracking links and bulk booking.
 *
 * Selection is limited to orders that have no consignment or whose last booking
 * failed or was abandoned mid-flight (a stale PENDING); a booked or parcel-in-
 * transit order has nothing left to book.
 */
export function CourierOrderList({
  workspaceSlug,
  canManage,
  orders,
  shipments,
}: {
  workspaceSlug: string
  canManage: boolean
  orders: OrderSummary[]
  shipments: Record<string, CourierShipmentView>
}) {
  const router = useRouter()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null
  )
  const [pending, startTransition] = useTransition()

  const base = `/dashboard/${workspaceSlug}/orders`
  const eligible = canManage
    ? orders.filter((order) => isSelectable(order, shipments[order.id]))
    : []
  const selectedEligible = eligible.filter((order) => selected.has(order.id))
  const allSelected =
    eligible.length > 0 && selectedEligible.length === eligible.length

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    setSelected(
      allSelected ? new Set() : new Set(eligible.map((order) => order.id))
    )
  }

  function bookSelected() {
    const orderIds = selectedEligible.map((order) => order.id)
    if (orderIds.length === 0) return

    setMessage(null)

    startTransition(async () => {
      const result = await bulkBookOrdersWithCourier({
        workspaceSlug,
        orderIds,
      })

      if (!result.ok) {
        setMessage({ ok: false, text: result.error })
        return
      }

      const firstError = result.results.find((entry) => !entry.ok)?.error
      const text =
        result.failed === 0
          ? `Booked ${result.booked} ${result.booked === 1 ? "order" : "orders"}.`
          : `Booked ${result.booked}; ${result.failed} failed.${firstError ? ` ${firstError}` : ""}`

      setMessage({ ok: result.failed === 0, text })
      setSelected(new Set())
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-3">
      {canManage && eligible.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#121212] px-4 py-3">
          <label className="flex items-center gap-2 text-xs text-white/60">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              className="size-4 accent-[#FF5C00]"
            />
            Select all bookable orders
          </label>

          <div className="flex flex-wrap items-center gap-3">
            {message && (
              <p
                role="status"
                className={message.ok ? "text-xs text-emerald-400" : "text-xs text-red-400"}
              >
                {message.text}
              </p>
            )}

            <Button
              type="button"
              disabled={pending || selectedEligible.length === 0}
              onClick={bookSelected}
              className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
            >
              {pending
                ? "Booking…"
                : `Book selected${selectedEligible.length > 0 ? ` (${selectedEligible.length})` : ""}`}
            </Button>
          </div>
        </div>
      )}

      {canManage && eligible.length === 0 && message && (
        <p
          role="status"
          className={message.ok ? "text-xs text-emerald-400" : "text-xs text-red-400"}
        >
          {message.text}
        </p>
      )}

      <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
        {orders.map((order) => {
          const shipment = shipments[order.id]
          const trackingUrl = shipment
            ? courierTrackingUrl(
                shipment.provider,
                shipment.trackingCode,
                shipment.consignmentId
              )
            : null
          const selectable = canManage && isSelectable(order, shipment)

          return (
            <li
              key={order.id}
              className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-white/[0.03]"
            >
              {canManage && (
                <input
                  type="checkbox"
                  aria-label={`Select order ${order.publicId}`}
                  checked={selected.has(order.id)}
                  disabled={!selectable}
                  onChange={() => toggle(order.id)}
                  className="size-4 shrink-0 accent-[#FF5C00] disabled:opacity-30"
                />
              )}

              <Link
                href={`${base}/${order.id}`}
                className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-4"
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
                  {shipment?.lastError && (
                    <p className="mt-0.5 truncate text-xs text-red-400/80">
                      {shipment.lastError}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  {shipment && (
                    <span className="text-xs text-white/40">
                      {COURIER_PROVIDER_NAMES[shipment.provider]}
                    </span>
                  )}
                  {shipment && (
                    <CourierStatusBadge status={shipment.status} />
                  )}
                  <OrderStatusBadge status={order.status} />
                  <span className="w-24 text-right text-sm font-medium text-white">
                    {formatPrice(order.totalMinor, order.currency)}
                  </span>
                </div>
              </Link>

              {trackingUrl && (
                <a
                  href={trackingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 text-xs font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
                >
                  Track
                </a>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
