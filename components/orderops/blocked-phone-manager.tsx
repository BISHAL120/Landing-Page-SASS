"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { formatDateTime } from "@/lib/format"
import { removeBlockedPhone, saveBlockedPhone } from "@/lib/orderops/actions"
import type { BlockedPhone } from "@/lib/orderops/types"

export function BlockedPhoneManager({
  workspaceSlug,
  storeId,
  phones,
}: {
  workspaceSlug: string
  storeId: string
  phones: BlockedPhone[]
}) {
  const router = useRouter()
  const [phone, setPhone] = useState("")
  const [reason, setReason] = useState("")
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null
  )
  const [pending, startTransition] = useTransition()

  function add() {
    setMessage(null)

    startTransition(async () => {
      const result = await saveBlockedPhone({
        workspaceSlug,
        storeId,
        phone,
        reason,
      })

      if (!result.ok) {
        setMessage({ ok: false, text: result.error })
        return
      }

      setPhone("")
      setReason("")
      setMessage({ ok: true, text: result.message ?? "Phone blocked." })
      router.refresh()
    })
  }

  function remove(id: string) {
    setMessage(null)

    startTransition(async () => {
      const result = await removeBlockedPhone({
        workspaceSlug,
        storeId,
        blockedPhoneId: id,
      })

      if (!result.ok) {
        setMessage({ ok: false, text: result.error })
        return
      }

      setMessage({ ok: true, text: result.message ?? "Phone unblocked." })
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex max-w-xl flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-4">
        <div className="grid gap-2">
          <Label htmlFor="blocked-phone">Phone number</Label>
          <Input
            id="blocked-phone"
            type="tel"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="01XXXXXXXXX"
            maxLength={40}
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="blocked-reason">
            Reason <span className="text-white/30">(optional)</span>
          </Label>
          <Input
            id="blocked-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="e.g. repeated fake COD orders"
            maxLength={200}
          />
        </div>

        {message && (
          <p
            role="status"
            className={message.ok ? "text-sm text-emerald-400" : "text-sm text-red-400"}
          >
            {message.text}
          </p>
        )}

        <div>
          <Button
            type="button"
            disabled={pending || phone.trim().length === 0}
            onClick={add}
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
          >
            {pending ? "Saving…" : "Block phone"}
          </Button>
        </div>

        <p className="text-xs text-white/40">
          Checkout is refused server-side for blocked numbers at this store only.
          Other stores and workspaces are unaffected.
        </p>
      </div>

      {phones.length === 0 ? (
        <p className="rounded-xl border border-dashed border-white/15 px-6 py-12 text-center text-sm text-white/45">
          No blocked phone numbers for this store.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {phones.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
            >
              <div className="min-w-0">
                <p className="font-mono text-sm text-white/85">{entry.phone}</p>
                <p className="mt-0.5 text-xs text-white/45">
                  {entry.reason ? `${entry.reason} · ` : ""}
                  Blocked {formatDateTime(entry.createdAt)}
                </p>
              </div>

              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => remove(entry.id)}
                className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white disabled:opacity-60"
              >
                Unblock
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
