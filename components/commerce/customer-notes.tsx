"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { updateCustomerNotes } from "@/lib/commerce/actions"

/**
 * The merchant's own notes about a customer.
 *
 * Only ever shown to the team that wrote them - `customers.notes` is not part of
 * anything a shopper sees, and the surrounding page says so.
 */
export function CustomerNotes({
  workspaceId,
  customerId,
  notes,
}: {
  workspaceId: string
  customerId: string
  notes: string | null
}) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(notes ?? "")
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  if (!editing) {
    return (
      <div className="flex flex-col gap-3">
        {notes ? (
          <p className="text-sm whitespace-pre-wrap text-white/70">{notes}</p>
        ) : (
          <p className="text-sm text-white/35">
            No notes yet. Only your team can see these.
          </p>
        )}

        <Button
          type="button"
          variant="outline"
          onClick={() => setEditing(true)}
          className="h-9 w-fit rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
        >
          {notes ? "Edit notes" : "Add a note"}
        </Button>
      </div>
    )
  }

  const save = () => {
    setError(null)

    startTransition(async () => {
      const result = await updateCustomerNotes(workspaceId, customerId, value)

      if (!result.ok) {
        setError(result.error)
        return
      }

      setEditing(false)
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <textarea
        value={value}
        onChange={(event) => setValue(event.target.value)}
        rows={4}
        maxLength={4000}
        autoFocus
        placeholder="Prefers email contact. Ordered twice before."
        className="rounded-lg border border-white/15 bg-white/[0.03] px-3 py-2 text-sm text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-3 focus-visible:ring-[#FF5C00]/30 focus-visible:outline-none"
      />

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <Button
          type="button"
          disabled={isPending}
          onClick={save}
          className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
        >
          {isPending ? "Saving…" : "Save"}
        </Button>

        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={() => {
            setValue(notes ?? "")
            setEditing(false)
            setError(null)
          }}
          className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white disabled:opacity-60"
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}
