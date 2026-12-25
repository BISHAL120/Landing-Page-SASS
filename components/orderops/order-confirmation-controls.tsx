"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import {
  logOrderCall,
  setOrderConfirmation,
} from "@/lib/orderops/actions"
import {
  ORDER_CONFIRMATION_LABELS,
  nextConfirmationStates,
  type OrderConfirmationState,
} from "@/lib/orderops/workflow"

export function OrderConfirmationControls({
  workspaceSlug,
  orderId,
  state,
  canManage,
}: {
  workspaceSlug: string
  orderId: string
  state: OrderConfirmationState
  canManage: boolean
}) {
  const router = useRouter()
  const [note, setNote] = useState("")
  const [nextForCall, setNextForCall] = useState<OrderConfirmationState | "">("")
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  if (!canManage) {
    return (
      <p className="text-sm text-white/40">
        Your role can see the confirmation state but cannot change it.
      </p>
    )
  }

  const nextStates = nextConfirmationStates(state)

  function changeState(next: OrderConfirmationState) {
    setError(null)
    setMessage(null)

    startTransition(async () => {
      const result = await setOrderConfirmation({
        workspaceSlug,
        orderId,
        state: next,
        note,
      })

      if (!result.ok) {
        setError(result.error)
        return
      }

      setNote("")
      setMessage(`Marked as ${ORDER_CONFIRMATION_LABELS[next]}.`)
      router.refresh()
    })
  }

  function logCall() {
    setError(null)
    setMessage(null)

    startTransition(async () => {
      const result = await logOrderCall({
        workspaceSlug,
        orderId,
        note,
        nextState: nextForCall === "" ? undefined : nextForCall,
      })

      if (!result.ok) {
        setError(result.error)
        return
      }

      setNote("")
      setNextForCall("")
      setMessage("Call attempt logged.")
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-2">
        <span className="text-sm text-white/50">
          Call / confirmation note{" "}
          <span className="text-white/30">(saved with state changes and calls)</span>
        </span>
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={2}
          maxLength={2000}
          placeholder="Who answered, what was agreed, next step…"
          className="rounded-lg border border-white/15 bg-white/[0.03] px-3 py-2 text-sm text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-3 focus-visible:ring-[#FF5C00]/30 focus-visible:outline-none"
        />
      </label>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      {message && <p className="text-sm text-emerald-400">{message}</p>}

      {nextStates.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-white/40">Change confirmation state</p>
          <div className="flex flex-wrap items-center gap-2">
            {nextStates.map((next) => (
              <Button
                key={next}
                type="button"
                disabled={pending}
                variant={next === "CONFIRMED" ? undefined : "outline"}
                onClick={() => changeState(next)}
                className={
                  next === "CONFIRMED"
                    ? "h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
                    : "h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white disabled:opacity-60"
                }
              >
                Mark {ORDER_CONFIRMATION_LABELS[next].toLowerCase()}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-xs text-white/40">
          This confirmation is final. No further state changes are allowed.
        </p>
      )}

      <div className="flex flex-col gap-2 rounded-lg border border-white/10 bg-white/[0.02] p-3">
        <p className="text-xs font-medium tracking-wide text-white/45 uppercase">
          Log a call attempt
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={nextForCall}
            onChange={(event) =>
              setNextForCall(event.target.value as OrderConfirmationState | "")
            }
            aria-label="Confirmation state after call"
            className="h-9 rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white focus-visible:border-[#FF5C00] focus-visible:outline-none"
          >
            <option value="">No state change</option>
            {nextStates.map((next) => (
              <option key={next} value={next}>
                {ORDER_CONFIRMATION_LABELS[next]}
              </option>
            ))}
          </select>

          <Button
            type="button"
            disabled={pending}
            variant="outline"
            onClick={logCall}
            className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white disabled:opacity-60"
          >
            Log call
          </Button>
        </div>
        <p className="text-[11px] text-white/35">
          Records who called, when, and the note above.
        </p>
      </div>
    </div>
  )
}
