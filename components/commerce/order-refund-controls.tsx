"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { refundOrder } from "@/lib/commerce/actions"
import type { OrderRefundRow, OrderStatus } from "@/lib/commerce/queries"
import { formatDateTime } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"

/**
 * Refunding an order.
 *
 * The whole amount, always. A partial refund needs an order status the enum does
 * not have, so offering the choice would mean offering something the order
 * cannot then describe.
 *
 * The reason is required rather than optional: it is the only part of a refund
 * that is not reconstructable afterwards, and it is what an accountant or a
 * chargeback defence will ask for.
 */

const REFUND_LABELS: Record<OrderRefundRow["status"], string> = {
  PENDING: "Starting",
  PROCESSING: "In progress with the provider",
  REFUNDED: "Refunded",
  FAILED: "Refund failed",
  CANCELLED: "Cancelled",
}

/** The order states a refund can begin from - mirrors `request_order_refund`. */
const REFUNDABLE: OrderStatus[] = ["PAID", "PROCESSING", "COMPLETED"]

export function OrderRefundControls({
  workspaceId,
  orderId,
  status,
  currency,
  totalMinor,
  refunds,
}: {
  workspaceId: string
  orderId: string
  status: OrderStatus
  currency: string
  totalMinor: number
  refunds: OrderRefundRow[]
}) {
  const router = useRouter()
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  // The most recent one, which is the only one that can be live: the database
  // allows a single non-failed refund per order.
  const latest = refunds[0] ?? null
  const canRefund = REFUNDABLE.includes(status) && !latest

  if (latest) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm text-white/80">
            {REFUND_LABELS[latest.status]}
          </span>
          <span className="text-sm text-white/60">
            {formatPrice(latest.amount_minor, latest.currency)}
          </span>
        </div>

        <p className="text-xs text-white/40">
          {formatDateTime(latest.created_at)}
          {latest.status === "REFUNDED" && latest.provider_refund_id
            ? ` · provider ref ${latest.provider_refund_id}`
            : ""}
        </p>

        <p className="text-xs text-white/40">Reason: {latest.reason}</p>

        {latest.last_error && (
          <p className="text-xs text-amber-400">{latest.last_error}</p>
        )}

        {latest.status === "FAILED" && (
          <p className="text-xs text-white/40">
            Nothing was refunded. You can try again.
          </p>
        )}
      </div>
    )
  }

  if (!canRefund) {
    return (
      <p className="text-sm text-white/40">
        {status === "REFUNDED"
          ? "This order has been refunded."
          : "This order cannot be refunded from here."}
      </p>
    )
  }

  if (!asking) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-white/50">
          Refunds the full {formatPrice(totalMinor, currency)} to the shopper.
        </p>

        <Button
          type="button"
          variant="outline"
          onClick={() => setAsking(true)}
          className="h-9 w-fit rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
        >
          Refund order
        </Button>
      </div>
    )
  }

  const submit = () => {
    setError(null)

    startTransition(async () => {
      const result = await refundOrder(workspaceId, orderId, reason)

      if (!result.ok) {
        setError(result.error)
        return
      }

      setAsking(false)
      setReason("")
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-white/70">
        Refund {formatPrice(totalMinor, currency)} to the shopper?
      </p>

      <label className="flex flex-col gap-2">
        <span className="text-sm text-white/50">
          Reason <span className="text-white/30">(recorded)</span>
        </span>
        <textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={2}
          maxLength={500}
          autoFocus
          placeholder="Damaged in transit"
          className="rounded-lg border border-white/15 bg-white/[0.03] px-3 py-2 text-sm text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-3 focus-visible:ring-[#FF5C00]/30 focus-visible:outline-none"
        />
      </label>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={isPending || reason.trim().length === 0}
          onClick={submit}
          className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
        >
          {isPending ? "Refunding…" : "Refund"}
        </Button>

        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={() => {
            setAsking(false)
            setReason("")
            setError(null)
          }}
          className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white disabled:opacity-60"
        >
          Cancel
        </Button>
      </div>

      <p className="text-xs text-white/35">
        This cannot be undone once the provider accepts it.
      </p>
    </div>
  )
}
