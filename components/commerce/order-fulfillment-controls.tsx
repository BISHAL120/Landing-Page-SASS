"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { updateOrderFulfillment } from "@/lib/commerce/actions"
import type { CodAdvanceStatus } from "@/lib/commerce/cod"
import type { OrderStatus } from "@/lib/commerce/queries"

/**
 * The fulfilment controls on an order.
 *
 * Only the transitions a merchant is allowed to make are offered, and they are
 * decided from the order's current state rather than from what the server might
 * accept: a button that produces an error is worse than no button.
 *
 * A note is optional. It is the merchant's own record, and the status history
 * keeps it alongside who made the change and when.
 */
export function OrderFulfillmentControls({
  workspaceId,
  orderId,
  status,
  advanceStatus,
}: {
  workspaceId: string
  orderId: string
  status: OrderStatus
  advanceStatus?: CodAdvanceStatus
}) {
  const router = useRouter()
  const [note, setNote] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  // Mirrors the transitions update_order_fulfillment accepts. Anything else -
  // an unpaid order, a cancelled one - has no controls at all.
  const nextSteps: ("PROCESSING" | "COMPLETED")[] =
    status === "PAID"
      ? ["PROCESSING", "COMPLETED"]
      : status === "PROCESSING"
        ? ["COMPLETED"]
        : status === "PENDING_CONFIRMATION" && advanceStatus !== "PENDING"
          ? ["PROCESSING", "COMPLETED"]
          : []

  if (nextSteps.length === 0) {
    return (
      <p className="text-sm text-white/40">
        {status === "COMPLETED"
          ? "This order is complete."
          : status === "PENDING_CONFIRMATION" && advanceStatus === "PENDING"
            ? "Verify the advance payment before confirming this order."
            : "This order cannot be fulfilled yet."}
      </p>
    )
  }

  const submit = (next: "PROCESSING" | "COMPLETED") => {
    setError(null)

    startTransition(async () => {
      const result = await updateOrderFulfillment(
        workspaceId,
        orderId,
        next,
        note
      )

      if (!result.ok) {
        setError(result.error)
        return
      }

      setNote("")
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-2">
        <span className="text-sm text-white/50">
          Note <span className="text-white/30">(optional)</span>
        </span>
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={2}
          maxLength={4000}
          placeholder="Anything the next person should know."
          className="rounded-lg border border-white/15 bg-white/[0.03] px-3 py-2 text-sm text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-3 focus-visible:ring-[#FF5C00]/30 focus-visible:outline-none"
        />
      </label>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {nextSteps.map((next) => (
          <Button
            key={next}
            type="button"
            disabled={isPending}
            onClick={() => submit(next)}
            variant={next === "COMPLETED" ? "outline" : undefined}
            className={
              next === "COMPLETED"
                ? "h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white disabled:opacity-60"
                : "h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
            }
          >
            {next === "PROCESSING" ? "Mark as processing" : "Mark as completed"}
          </Button>
        ))}
      </div>

      <p className="text-xs text-white/35">
        A verified payment is the only thing that can mark an order paid, so it
        is not offered here.
      </p>
    </div>
  )
}
