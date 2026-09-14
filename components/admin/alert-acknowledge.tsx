"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { acknowledgePlatformAlert } from "@/lib/observability/admin-actions"
import { cn } from "@/lib/utils"

/**
 * Acknowledging one open alert.
 *
 * Only an OPEN, unacknowledged alert can be acknowledged, and the database
 * enforces it. The reason is required, like every other operator action, and it
 * is what the audit row records.
 */
export function AlertAcknowledge({
  alertId,
  acknowledged,
}: {
  alertId: string
  acknowledged: boolean
}) {
  const router = useRouter()
  const [reason, setReason] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  if (acknowledged) {
    return <span className="text-xs text-emerald-400">acknowledged</span>
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="Reason"
          aria-label="Reason for acknowledging the alert"
          className="h-8 w-40 rounded-lg border border-white/10 bg-white/[0.02] px-2 text-xs text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
        />

        <Button
          type="button"
          variant="outline"
          disabled={isPending || reason.trim().length === 0}
          onClick={() => {
            setError(null)
            setMessage(null)

            startTransition(async () => {
              const result = await acknowledgePlatformAlert({ alertId, reason })

              if (!result.ok) {
                setError(result.error)
                return
              }

              setMessage("Acknowledged.")
              setReason("")
              router.refresh()
            })
          }}
          className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/70 hover:bg-white/5 hover:text-white disabled:opacity-40"
        >
          Acknowledge
        </Button>
      </div>

      {(message || error) && (
        <p
          role={error ? "alert" : "status"}
          className={cn("text-xs", error ? "text-red-300" : "text-emerald-300")}
        >
          {error ?? message}
        </p>
      )}
    </div>
  )
}
