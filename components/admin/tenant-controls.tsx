"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import {
  cancelTenantOperation,
  requestTenantOperation,
  retryProvisioningJob,
  retryTenantOperation,
  type AdminResult,
} from "@/lib/admin/actions"
import { cn } from "@/lib/utils"

const KINDS = [
  { value: "PROVISION_DEDICATED", label: "Provision dedicated storage" },
  { value: "MIGRATE_SCHEMA", label: "Migrate to the next schema version" },
] as const

/**
 * Tenant operations: legacy request queue plus Phase D provisioning job retry.
 *
 * Provisioning itself runs through lib/tenancy/provisioning.ts (resumable Neon
 * steps); this panel only shows status/errors and requeues a failed job. No
 * connection string or runtime role is ever rendered here.
 */
export function TenantControls({
  workspaceId,
  storageMode,
  failedOperations,
  openOperations,
  provisioningJobs,
}: {
  workspaceId: string
  storageMode: string
  failedOperations: { id: string; kind: string; errorDetail: string | null }[]
  openOperations: { id: string; kind: string }[]
  provisioningJobs: {
    id: string
    kind: string
    status: string
    currentStep: string | null
    attempts: number
    errorCode: string | null
    errorDetail: string | null
  }[]
}) {
  const router = useRouter()
  const [kind, setKind] = useState<string>(KINDS[0].value)
  const [reason, setReason] = useState("")
  const [retryReasons, setRetryReasons] = useState<Record<string, string>>({})
  const [cancelReasons, setCancelReasons] = useState<Record<string, string>>({})
  const [jobRetryReasons, setJobRetryReasons] = useState<
    Record<string, string>
  >({})
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const run = (
    operation: () => Promise<AdminResult>,
    success: string,
    clear: () => void
  ) => {
    setError(null)
    setMessage(null)

    startTransition(async () => {
      try {
        const result = await operation()

        if (!result.ok) {
          setError(result.error)
          return
        }

        clear()
        setMessage(success)
        router.refresh()
      } catch {
        setError("Something went wrong. Try again.")
      }
    })
  }

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-4">
      <p className="text-xs text-white/45">
        Legacy requests are recorded and audited in the operation queue. Premium
        provisioning runs through resumable Neon jobs below; connection strings
        are encrypted and never shown here. Current storage mode: {storageMode}.
      </p>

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
          <label className="text-xs text-white/40" htmlFor="tenant-kind">
            Operation
          </label>
          <select
            id="tenant-kind"
            value={kind}
            onChange={(event) => setKind(event.target.value)}
            className="h-9 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
          >
            {KINDS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs text-white/40" htmlFor="tenant-reason">
            Reason
          </label>
          <input
            id="tenant-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Premium upgrade requested"
            className="h-9 w-64 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
          />
        </div>

        <Button
          type="button"
          disabled={isPending || reason.trim().length === 0}
          onClick={() =>
            run(
              () => requestTenantOperation({ workspaceId, kind, reason }),
              "Operation queued.",
              () => setReason("")
            )
          }
          className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
        >
          Queue request
        </Button>
      </div>

      {provisioningJobs.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-white/[0.06] pt-3">
          <p className="text-xs font-medium text-white/60">
            Provisioning jobs
          </p>

          {provisioningJobs.map((job) => (
            <div
              key={job.id}
              className="flex flex-wrap items-end gap-2 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <p className="font-mono text-xs text-white/70">
                  {job.kind} · {job.status}
                  {job.currentStep ? ` · ${job.currentStep}` : ""}
                  {job.attempts > 0 ? ` · ${job.attempts} attempts` : ""}
                </p>
                {job.errorDetail && (
                  <p className="mt-0.5 text-xs text-red-300/80">
                    {job.errorCode ? `${job.errorCode}: ` : ""}
                    {job.errorDetail}
                  </p>
                )}
              </div>

              {job.status === "failed" && (
                <>
                  <input
                    value={jobRetryReasons[job.id] ?? ""}
                    onChange={(event) =>
                      setJobRetryReasons((current) => ({
                        ...current,
                        [job.id]: event.target.value,
                      }))
                    }
                    placeholder="Reason to retry"
                    aria-label={`Reason to retry provisioning job ${job.id}`}
                    className="h-8 w-40 rounded-lg border border-white/10 bg-white/[0.02] px-2 text-xs text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={
                      isPending ||
                      (jobRetryReasons[job.id] ?? "").trim().length === 0
                    }
                    onClick={() =>
                      run(
                        () =>
                          retryProvisioningJob({
                            jobId: job.id,
                            workspaceId,
                            reason: jobRetryReasons[job.id] ?? "",
                          }),
                        "Provisioning job requeued.",
                        () =>
                          setJobRetryReasons((current) => ({
                            ...current,
                            [job.id]: "",
                          }))
                      )
                    }
                    className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/70 hover:bg-white/5 hover:text-white disabled:opacity-40"
                  >
                    Retry
                  </Button>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {failedOperations.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-white/[0.06] pt-3">
          <p className="text-xs font-medium text-white/60">Failed operations</p>

          {failedOperations.map((operation) => (
            <div
              key={operation.id}
              className="flex flex-wrap items-end gap-2 rounded-lg border border-red-500/20 bg-red-500/[0.04] px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <p className="font-mono text-xs text-white/70">
                  {operation.kind}
                </p>
                {operation.errorDetail && (
                  <p className="mt-0.5 text-xs text-red-300/80">
                    {operation.errorDetail}
                  </p>
                )}
              </div>

              <input
                value={retryReasons[operation.id] ?? ""}
                onChange={(event) =>
                  setRetryReasons((current) => ({
                    ...current,
                    [operation.id]: event.target.value,
                  }))
                }
                placeholder="Reason"
                aria-label={`Reason to retry ${operation.kind}`}
                className="h-8 w-40 rounded-lg border border-white/10 bg-white/[0.02] px-2 text-xs text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
              />

              <Button
                type="button"
                variant="outline"
                disabled={
                  isPending || (retryReasons[operation.id] ?? "").trim().length === 0
                }
                onClick={() =>
                  run(
                    () =>
                      retryTenantOperation({
                        operationId: operation.id,
                        workspaceId,
                        reason: retryReasons[operation.id] ?? "",
                      }),
                    "Operation requeued.",
                    () =>
                      setRetryReasons((current) => ({
                        ...current,
                        [operation.id]: "",
                      }))
                  )
                }
                className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/70 hover:bg-white/5 hover:text-white disabled:opacity-40"
              >
                Retry
              </Button>
            </div>
          ))}
        </div>
      )}

      {openOperations.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-white/[0.06] pt-3">
          <p className="text-xs font-medium text-white/60">
            Open requests
          </p>

          {openOperations.map((operation) => (
            <div
              key={operation.id}
              className="flex flex-wrap items-end gap-2 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2"
            >
              <p className="min-w-0 flex-1 font-mono text-xs text-white/70">
                {operation.kind}
              </p>

              <input
                value={cancelReasons[operation.id] ?? ""}
                onChange={(event) =>
                  setCancelReasons((current) => ({
                    ...current,
                    [operation.id]: event.target.value,
                  }))
                }
                placeholder="Reason to cancel"
                aria-label={`Reason to cancel ${operation.kind}`}
                className="h-8 w-40 rounded-lg border border-white/10 bg-white/[0.02] px-2 text-xs text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
              />

              <Button
                type="button"
                variant="outline"
                disabled={
                  isPending || (cancelReasons[operation.id] ?? "").trim().length === 0
                }
                onClick={() =>
                  run(
                    () =>
                      cancelTenantOperation({
                        operationId: operation.id,
                        workspaceId,
                        reason: cancelReasons[operation.id] ?? "",
                      }),
                    "Operation cancelled.",
                    () =>
                      setCancelReasons((current) => ({
                        ...current,
                        [operation.id]: "",
                      }))
                  )
                }
                className="h-8 rounded-lg border-amber-500/40 bg-transparent text-xs text-amber-200 hover:bg-amber-500/10 disabled:opacity-40"
              >
                Cancel
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
