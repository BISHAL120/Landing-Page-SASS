"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { verifyCodAdvance } from "@/lib/commerce/actions"

/**
 * Seller control for verifying a COD advance payment.
 *
 * The button is only rendered for order.manage roles, but the server action and
 * the `verify_cod_advance` RPC both enforce ADMIN/OWNER membership and workspace
 * scope — a hidden button is not a control.
 */
export function OrderCodAdvanceControls({
  workspaceId,
  orderId,
}: {
  workspaceId: string
  orderId: string
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const verify = () => {
    setError(null)

    startTransition(async () => {
      const result = await verifyCodAdvance(workspaceId, orderId)

      if (!result.ok) {
        setError(result.error)
        return
      }

      router.refresh()
    })
  }

  return (
    <div className="mt-4 flex flex-col gap-2">
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <Button
        type="button"
        disabled={isPending}
        onClick={verify}
        className="h-9 w-fit rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
      >
        {isPending ? "Verifying…" : "Verify advance received"}
      </Button>
      <p className="text-xs text-white/35">
        Confirm the TrxID in your bKash/Nagad account first. Verifying reduces
        the amount due on delivery and records who checked it.
      </p>
    </div>
  )
}
