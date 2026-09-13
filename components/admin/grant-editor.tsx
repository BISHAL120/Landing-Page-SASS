"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { grantFeature, revokeFeature } from "@/lib/admin/actions"
import type { AdminGrant } from "@/lib/admin/queries"
import { cn } from "@/lib/utils"

/**
 * Grant a feature to one workspace, or take a grant back.
 *
 * The value control follows the feature's declared type, because the database
 * refuses a value that does not match it — and an operator who is told "this
 * feature takes a number" only after pressing save has been told too late. A
 * numeric feature also accepts "unlimited", which the database spells as JSON
 * null.
 */
export function GrantEditor({
  workspaceId,
  features,
  grants,
}: {
  workspaceId: string
  features: { key: string; name: string; valueType: string }[]
  grants: AdminGrant[]
}) {
  const router = useRouter()
  const [featureKey, setFeatureKey] = useState(features[0]?.key ?? "")
  const [booleanValue, setBooleanValue] = useState("true")
  const [numberValue, setNumberValue] = useState("1")
  const [enumValue, setEnumValue] = useState("")
  const [unlimited, setUnlimited] = useState(false)
  const [reason, setReason] = useState("")
  const [revokeReason, setRevokeReason] = useState("")
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const selected = features.find((feature) => feature.key === featureKey)
  const valueType = selected?.valueType ?? "BOOLEAN"

  const run = (operation: () => Promise<{ ok: boolean; error?: string }>) => {
    setError(null)
    setMessage(null)

    startTransition(async () => {
      const result = await operation()

      if (!result.ok) {
        setError(result.error ?? "Something went wrong.")
        return
      }

      setMessage("Saved.")
      setReason("")
      setRevokeReason("")
      router.refresh()
    })
  }

  const grant = () => {
    let value: boolean | number | string | null = null

    if (valueType === "BOOLEAN") {
      value = booleanValue === "true"
    } else if (valueType === "ENUM") {
      value = enumValue.trim()
    } else if (unlimited) {
      value = null
    } else {
      const parsed = Number(numberValue)

      // `Number("")` is 0 and `Number("x")` is NaN, and NaN would serialise to
      // JSON null — which the database stores as an unlimited grant. A typo must
      // not become an unbounded limit.
      if (!Number.isFinite(parsed) || parsed < 0) {
        setMessage(null)
        setError("That feature takes a non-negative number.")
        return
      }

      value = parsed
    }

    run(() =>
      grantFeature({
        workspaceId,
        featureKey,
        value,
        reason,
      })
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-[#121212] p-4">
        <p className="text-xs text-white/45">
          A grant overrides the plan for this workspace, and needs a reason. It is
          recorded in the audit log and can be revoked here.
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
            <label className="text-xs text-white/40" htmlFor="grant-feature">
              Feature
            </label>
            <select
              id="grant-feature"
              value={featureKey}
              onChange={(event) => {
                // The value controls follow the selected feature's type; carrying
                // the previous feature's state across would, say, leave
                // "Unlimited" ticked on a feature that cannot take it.
                setFeatureKey(event.target.value)
                setUnlimited(false)
                setBooleanValue("true")
                setNumberValue("1")
                setEnumValue("")
              }}
              className="h-9 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
            >
              {features.map((feature) => (
                <option key={feature.key} value={feature.key}>
                  {feature.name} ({feature.key})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-xs text-white/40">Value</span>

            {valueType === "BOOLEAN" ? (
              <select
                aria-label="Granted value"
                value={booleanValue}
                onChange={(event) => setBooleanValue(event.target.value)}
                className="h-9 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
              >
                <option value="true">Included</option>
                <option value="false">Not included</option>
              </select>
            ) : valueType === "ENUM" ? (
              <input
                aria-label="Granted value"
                value={enumValue}
                onChange={(event) => setEnumValue(event.target.value)}
                placeholder="Value"
                className="h-9 w-40 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
              />
            ) : (
              <div className="flex items-center gap-2">
                <input
                  aria-label="Granted amount"
                  value={numberValue}
                  onChange={(event) => setNumberValue(event.target.value)}
                  disabled={unlimited}
                  inputMode="numeric"
                  className="h-9 w-28 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none disabled:opacity-40"
                />
                <label className="flex items-center gap-1.5 text-xs text-white/50">
                  <input
                    type="checkbox"
                    checked={unlimited}
                    onChange={(event) => setUnlimited(event.target.checked)}
                  />
                  Unlimited
                </label>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-white/40" htmlFor="grant-reason">
              Reason
            </label>
            <input
              id="grant-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Support gesture"
              className="h-9 w-56 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
            />
          </div>

          <Button
            type="button"
            disabled={isPending || reason.trim().length === 0}
            onClick={grant}
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
          >
            Grant
          </Button>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs text-white/40" htmlFor="revoke-reason">
            Reason for a revocation
          </label>
          <input
            id="revoke-reason"
            value={revokeReason}
            onChange={(event) => setRevokeReason(event.target.value)}
            placeholder="Gesture over"
            className="h-9 w-72 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
          />
        </div>
      </div>

      {grants.length === 0 ? (
        <p className="text-xs text-white/40">
          No active grants. This workspace gets what its plan says.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {grants.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0">
                <p className="font-mono text-xs text-white/70">
                  {entry.featureKey}
                </p>
                <p className="mt-0.5 text-xs text-white/45">
                  {entry.value === null
                    ? "unlimited"
                    : JSON.stringify(entry.value)}{" "}
                  · {entry.reason}
                </p>
              </div>

              <Button
                type="button"
                variant="outline"
                disabled={isPending || revokeReason.trim().length === 0}
                title={
                  revokeReason.trim().length === 0
                    ? "Type a revocation reason above first."
                    : undefined
                }
                onClick={() =>
                  run(() =>
                    revokeFeature({
                      workspaceId,
                      featureKey: entry.featureKey,
                      reason: revokeReason,
                    })
                  )
                }
                className="h-8 shrink-0 rounded-lg border-white/15 bg-transparent text-xs text-white/70 hover:bg-white/5 hover:text-white disabled:opacity-40"
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
