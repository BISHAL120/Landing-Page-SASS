"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"

import { Button } from "@/components/ui/button"
import { OrderConfirmationBadge } from "@/components/orderops/order-confirmation-badge"
import { DuplicateWarningBadge } from "@/components/orderops/duplicate-warning"
import { bulkConfirmOrders } from "@/lib/orderops/actions"
import type { CallQueueOrder, DuplicateOrderFlag } from "@/lib/orderops/types"
import { formatDateTime } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"

const CONFIRMABLE = new Set(["PENDING_CALL", "UNREACHABLE"])

export function CallQueueList({
  workspaceSlug,
  orders,
  duplicateFlags,
  canManage,
}: {
  workspaceSlug: string
  orders: CallQueueOrder[]
  duplicateFlags: Record<string, DuplicateOrderFlag>
  canManage: boolean
}) {
  const router = useRouter()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const confirmable = orders.filter((order) =>
    CONFIRMABLE.has(order.confirmationState)
  )
  const selectedIds = orders
    .filter((order) => selected.has(order.id) && CONFIRMABLE.has(order.confirmationState))
    .map((order) => order.id)

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    if (selectedIds.length === confirmable.length) {
      setSelected(new Set())
      return
    }
    setSelected(new Set(confirmable.map((order) => order.id)))
  }

  function confirmSelected() {
    if (selectedIds.length === 0) {
      return
    }

    setError(null)
    setMessage(null)

    startTransition(async () => {
      const result = await bulkConfirmOrders({
        workspaceSlug,
        orderIds: selectedIds,
      })

      if (!result.ok) {
        setError(result.error)
        return
      }

      setSelected(new Set())
      setMessage(result.message ?? "Orders confirmed.")
      router.refresh()
    })
  }

  if (orders.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-white/15 px-6 py-12 text-center text-sm text-white/45">
        No orders in this state. Try another filter.
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      {message && <p className="text-sm text-emerald-400">{message}</p>}

      {canManage && confirmable.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
          <label className="flex items-center gap-2 text-sm text-white/70">
            <input
              type="checkbox"
              checked={
                selectedIds.length > 0 &&
                selectedIds.length === confirmable.length
              }
              onChange={toggleAll}
              className="size-4 accent-[#FF5C00]"
            />
            Select all confirmable ({confirmable.length})
          </label>

          <Button
            type="button"
            disabled={pending || selectedIds.length === 0}
            onClick={confirmSelected}
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-50"
          >
            {pending
              ? "Confirming…"
              : `Bulk confirm (${selectedIds.length})`}
          </Button>
        </div>
      )}

      <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
        {orders.map((order) => {
          const canConfirm = CONFIRMABLE.has(order.confirmationState)
          const isSelected = selected.has(order.id)
          const flag = duplicateFlags[order.id]

          return (
            <li
              key={order.id}
              className="flex flex-wrap items-center gap-4 px-4 py-3.5"
            >
              {canManage && canConfirm ? (
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => toggle(order.id)}
                  aria-label={`Select ${order.publicId}`}
                  className="size-4 shrink-0 accent-[#FF5C00]"
                />
              ) : (
                <span className="size-4 shrink-0" aria-hidden="true" />
              )}

              <Link
                href={`/dashboard/${workspaceSlug}/orders/${order.id}`}
                className="min-w-0 flex-1 transition-opacity hover:opacity-80"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-white/70">
                    {order.publicId}
                  </span>
                  <OrderConfirmationBadge state={order.confirmationState} />
                  <DuplicateWarningBadge flag={flag} />
                </div>
                <p className="mt-1 truncate text-sm text-white/85">
                  {order.customerName ?? order.customerEmail}
                </p>
                <p className="mt-0.5 truncate text-xs text-white/45">
                  {order.customerPhone ?? "No phone"} · {order.storeName || "Store"} ·{" "}
                  {formatDateTime(order.createdAt)}
                </p>
              </Link>

              {order.customerPhone && (
                <a
                  href={`tel:${order.customerPhone.replace(/[^+\d]/g, "")}`}
                  aria-label={`Call ${order.customerName ?? order.customerPhone}`}
                  className="shrink-0 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/80 transition-colors hover:border-[#FF5C00] hover:text-white"
                >
                  Call
                </a>
              )}

              <span className="w-24 shrink-0 text-right text-sm font-medium text-white">
                {formatPrice(order.totalMinor, order.currency)}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
