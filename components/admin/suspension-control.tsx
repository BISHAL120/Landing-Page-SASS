"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import {
  reactivateProfile,
  reactivateStore,
  reactivateWorkspace,
  suspendProfile,
  suspendStore,
  suspendWorkspace,
  type AdminResult,
} from "@/lib/admin/actions"
import { cn } from "@/lib/utils"

/**
 * Suspend or reactivate one thing, with a reason.
 *
 * One component for workspaces, accounts and stores, because the interaction is
 * identical and the difference is only which function it calls. The reason is
 * required by the database as well as by this form — it is the only record of why
 * somebody lost access.
 */
export function SuspensionControl({
  kind,
  id,
  workspaceId,
  isSuspended,
  suspendedReason,
  note,
}: {
  kind: "workspace" | "account" | "store"
  id: string
  /** The owning workspace, for revalidating the store's detail page. */
  workspaceId?: string
  isSuspended: boolean
  suspendedReason: string | null
  /** Shown under the buttons to say what suspending this actually does. */
  note?: string
}) {
  const router = useRouter()
  const [reason, setReason] = useState("")
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const submit = (reactivate: boolean) => {
    setError(null)
    setMessage(null)

    startTransition(async () => {
      const trimmed = reason.trim()

      const result: AdminResult = reactivate
        ? kind === "workspace"
          ? await reactivateWorkspace({ workspaceId: id, reason: trimmed })
          : kind === "account"
            ? await reactivateProfile({ userId: id, reason: trimmed })
            : await reactivateStore({
                storeId: id,
                workspaceId: workspaceId ?? "",
                reason: trimmed,
              })
        : kind === "workspace"
          ? await suspendWorkspace({ workspaceId: id, reason: trimmed })
          : kind === "account"
            ? await suspendProfile({ userId: id, reason: trimmed })
            : await suspendStore({
                storeId: id,
                workspaceId: workspaceId ?? "",
                reason: trimmed,
              })

      if (!result.ok) {
        setError(result.error)
        return
      }

      setReason("")
      setMessage(reactivate ? "Reactivated." : "Suspended.")
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-[#121212] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-white">
            {isSuspended ? "Suspended" : "Active"}
          </h2>
          <p className="mt-1 max-w-xl text-xs text-white/45">
            {isSuspended
              ? suspendedReason
                ? `Reason on record: ${suspendedReason}`
                : // A store has no reason column: the operator's reason lives in
                  // the audit log with the action, so "none given" would be wrong.
                  "Suspended. The reason is recorded in the audit log."
              : (note ??
                "Suspending takes access away immediately. Nothing is deleted, and reactivating restores it.")}
          </p>
        </div>
      </div>

      {(message || error) && (
        <p
          role={error ? "alert" : "status"}
          className={cn(
            "rounded-lg border px-3 py-2 text-sm",
            error
              ? "border-red-500/30 bg-red-500/[0.06] text-red-200"
              : "border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-200"
          )}
        >
          {error ?? message}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label
            className="text-xs text-white/40"
            htmlFor={`suspension-reason-${kind}-${id}`}
          >
            Reason
          </label>
          <input
            id={`suspension-reason-${kind}-${id}`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={
              isSuspended ? "Why access is being restored" : "Why access is leaving"
            }
            className="h-9 w-72 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
          />
        </div>

        {isSuspended ? (
          <Button
            type="button"
            disabled={isPending || reason.trim().length === 0}
            onClick={() => submit(true)}
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
          >
            Reactivate
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={isPending || reason.trim().length === 0}
            onClick={() => submit(false)}
            className="h-9 rounded-lg border-amber-500/40 bg-transparent text-sm text-amber-200 hover:bg-amber-500/10 disabled:opacity-60"
          >
            Suspend
          </Button>
        )}
      </div>
    </div>
  )
}
