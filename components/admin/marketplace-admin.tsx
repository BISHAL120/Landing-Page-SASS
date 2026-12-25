"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  grantMarketplaceVariant,
  recordMarketplacePurchase,
  revokeMarketplaceVariant,
  saveMarketplaceVariant,
  searchWorkspaces,
  syncMarketplaceCatalog,
  type AdminWorkspaceOption,
} from "@/lib/admin/actions"
import type {
  AdminMarketplaceGrant,
  AdminMarketplaceVariant,
} from "@/lib/admin/queries"
import { cn } from "@/lib/utils"

/**
 * Catalogue administration.
 *
 * Two jobs on one screen: what a section *is* commercially (its lifecycle and
 * how it is obtained), and who has been given access to it. Both are operator
 * decisions, and both are audited by the functions they call.
 *
 * Promoting a variant to PLAN is the switch that makes a section premium, and it
 * is deliberately a per-variant choice rather than a bulk one: a variant already
 * on merchants' pages keeps working (the install gate only refuses *new* adds),
 * but every workspace on a plan without an included allowance stops being able
 * to add it.
 */

type Draft = {
  lifecycle: string
  entitlementType: string
  currency: string
  amountMinor: string
}

const LIFECYCLES = ["PUBLISHED", "DRAFT", "RETIRED"] as const
const ENTITLEMENTS = ["FREE", "PLAN", "PURCHASE"] as const

function draftFor(variant: AdminMarketplaceVariant): Draft {
  return {
    lifecycle: variant.lifecycle,
    entitlementType: variant.entitlementType,
    currency: variant.currency,
    amountMinor: String(variant.amountMinor),
  }
}

const inputClass =
  "h-9 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"

export function MarketplaceAdmin({
  variants,
  grants,
}: {
  variants: AdminMarketplaceVariant[]
  grants: AdminMarketplaceGrant[]
}) {
  const router = useRouter()
  // A soft refresh can change the server rows under the table (a sync adds
  // variants; the database normalises a saved value). Keying the draft state off
  // a signature of those rows means the table never keeps pre-refresh values, and
  // a variant that has just appeared gets a complete draft instead of a partial
  // one that would save `undefined` fields.
  const signature = variants
    .map(
      (variant) =>
        `${variant.id}:${variant.lifecycle}:${variant.entitlementType}:${variant.currency}:${variant.amountMinor}`
    )
    .join("|")

  const [syncedSignature, setSyncedSignature] = useState(signature)
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(variants.map((variant) => [variant.id, draftFor(variant)]))
  )
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const [query, setQuery] = useState("")
  const [results, setResults] = useState<AdminWorkspaceOption[]>([])
  const [selectedWorkspace, setSelectedWorkspace] =
    useState<AdminWorkspaceOption | null>(null)
  const [grantVariantId, setGrantVariantId] = useState(variants[0]?.id ?? "")
  const [reason, setReason] = useState("")
  const [purchaseAmount, setPurchaseAmount] = useState("")
  const [purchaseCurrency, setPurchaseCurrency] = useState("BDT")
  const [purchaseReference, setPurchaseReference] = useState("")

  if (signature !== syncedSignature) {
    setSyncedSignature(signature)
    setDrafts(
      Object.fromEntries(variants.map((variant) => [variant.id, draftFor(variant)]))
    )

    if (!variants.some((variant) => variant.id === grantVariantId)) {
      setGrantVariantId(variants[0]?.id ?? "")
    }
  }

  const drift = variants.filter((variant) => !variant.inRegistry)

  const update = (id: string, patch: Partial<Draft>) => {
    setDrafts((current) => ({ ...current, [id]: { ...current[id]!, ...patch } }))
  }

  const run = (
    operation: () => Promise<{ ok: boolean; error?: string; message?: string }>
  ) => {
    setError(null)
    setMessage(null)

    startTransition(async () => {
      const result = await operation()

      if (!result.ok) {
        setError(result.error ?? "Something went wrong.")
        return
      }

      setMessage(result.message ?? "Saved.")
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-8">
      {(message || error) && (
        <p
          role={error ? "alert" : "status"}
          className={cn(
            "rounded-xl border px-4 py-3 text-sm",
            error
              ? "border-red-500/30 bg-red-500/[0.06] text-red-200"
              : "border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-200"
          )}
        >
          {error ?? message}
        </p>
      )}

      {/* Sync -------------------------------------------------------------- */}
      <section className="flex flex-col gap-3 rounded-xl border border-white/10 bg-[#121212] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-medium text-white">Registry sync</h2>
            <p className="mt-1 text-xs text-white/45">
              Publishes sections that are compiled into the app but missing from
              the catalogue. Never overwrites a name, lifecycle or price you have
              set here.
            </p>
          </div>

          <Button
            type="button"
            disabled={isPending}
            onClick={() =>
              run(async () => {
                const result = await syncMarketplaceCatalog()

                if (!result.ok) {
                  return result
                }

                return {
                  ok: true,
                  message: `Catalogue synced — ${result.synced} ${
                    result.synced === 1 ? "variant" : "variants"
                  } present.`,
                }
              })
            }
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
          >
            Sync with the code registry
          </Button>
        </div>

        {drift.length > 0 && (
          <p className="text-xs text-amber-300/80">
            {drift.length}{" "}
            {drift.length === 1 ? "entry is" : "entries are"} no longer in the
            code build: {drift.map((variant) => variant.registryKey).join(", ")}.
            Retire them once nobody is using them.
          </p>
        )}
      </section>

      {/* Catalogue --------------------------------------------------------- */}
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Catalogue
        </h2>

        <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#121212]">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-white/10 text-xs text-white/40">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Section</th>
                <th scope="col" className="px-4 py-3 font-medium">Lifecycle</th>
                <th scope="col" className="px-4 py-3 font-medium">Access</th>
                <th scope="col" className="px-4 py-3 font-medium">In use</th>
                <th scope="col" className="px-4 py-3 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-white/[0.06]">
              {variants.map((variant) => {
                const draft = drafts[variant.id] ?? draftFor(variant)

                return (
                  <tr key={variant.id}>
                    <td className="px-4 py-3">
                      <p className="font-medium text-white">
                        {variant.itemName}
                      </p>
                      <p className="mt-0.5 font-mono text-xs text-white/35">
                        {variant.registryKey}
                      </p>
                      {!variant.inRegistry && (
                        <Badge
                          variant="outline"
                          className="mt-1 border-amber-500/40 text-amber-300"
                        >
                          Not in this build
                        </Badge>
                      )}
                    </td>

                    <td className="px-4 py-3">
                      <select
                        value={draft.lifecycle}
                        onChange={(event) =>
                          update(variant.id, { lifecycle: event.target.value })
                        }
                        className={inputClass}
                        aria-label={`Lifecycle for ${variant.registryKey}`}
                      >
                        {LIFECYCLES.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <select
                          value={draft.entitlementType}
                          onChange={(event) => {
                            const entitlementType = event.target.value

                            // A price cannot survive the move away from PURCHASE
                            // — the table refuses a priced FREE/PLAN row — and
                            // the amount input is hidden once the type changes,
                            // so leaving it set would be unclearable.
                            update(
                              variant.id,
                              entitlementType === "PURCHASE"
                                ? { entitlementType }
                                : { entitlementType, amountMinor: "0" }
                            )
                          }}
                          className={inputClass}
                          aria-label={`Access for ${variant.registryKey}`}
                        >
                          {ENTITLEMENTS.map((value) => (
                            <option key={value} value={value}>
                              {value}
                            </option>
                          ))}
                        </select>

                        {draft.entitlementType === "PURCHASE" && (
                          <>
                            <input
                              value={draft.currency}
                              onChange={(event) =>
                                update(variant.id, {
                                  currency: event.target.value.toUpperCase(),
                                })
                              }
                              maxLength={3}
                              aria-label={`Currency for ${variant.registryKey}`}
                              className={cn(inputClass, "w-16")}
                            />
                            <input
                              value={draft.amountMinor}
                              onChange={(event) =>
                                update(variant.id, {
                                  amountMinor: event.target.value,
                                })
                              }
                              inputMode="numeric"
                              aria-label={`Amount for ${variant.registryKey}`}
                              className={cn(inputClass, "w-24")}
                            />
                          </>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3 text-xs text-white/50">
                      {variant.installations} on stores
                      {variant.grants > 0 && <> · {variant.grants} granted</>}
                    </td>

                    <td className="px-4 py-3 text-right">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isPending}
                        onClick={() =>
                          run(() =>
                            saveMarketplaceVariant({
                              variantId: variant.id,
                              lifecycle: draft.lifecycle,
                              entitlementType: draft.entitlementType,
                              currency: draft.currency,
                              amountMinor:
                                Number.parseInt(draft.amountMinor, 10) || 0,
                            })
                          )
                        }
                        className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
                      >
                        Save
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Grants ------------------------------------------------------------ */}
      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Grants
        </h2>

        <div className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-4">
          <p className="text-xs text-white/45">
            Give a workspace a section it is not entitled to by plan — a
            promotion, a refund in kind, a support gesture. A reason is required
            and is recorded.
          </p>

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40" htmlFor="workspace-search">
                Workspace
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="workspace-search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search slug or name"
                  className={cn(inputClass, "w-56")}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={isPending || query.trim().length === 0}
                  onClick={() =>
                    run(async () => {
                      const found = await searchWorkspaces(query)
                      setResults(found)

                      return {
                        ok: true,
                        message:
                          found.length === 0
                            ? "No workspaces matched."
                            : `${found.length} ${
                                found.length === 1 ? "workspace" : "workspaces"
                              } found.`,
                      }
                    })
                  }
                  className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
                >
                  Search
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40" htmlFor="grant-variant">
                Section
              </label>
              <select
                id="grant-variant"
                value={grantVariantId}
                onChange={(event) => setGrantVariantId(event.target.value)}
                className={inputClass}
              >
                {variants.map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {variant.registryKey}
                  </option>
                ))}
              </select>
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
                className={cn(inputClass, "w-56")}
              />
            </div>

            <Button
              type="button"
              disabled={
                isPending ||
                !selectedWorkspace ||
                grantVariantId.length === 0 ||
                reason.trim().length === 0
              }
              onClick={() => {
                const workspace = selectedWorkspace
                if (!workspace) return

                run(() =>
                  grantMarketplaceVariant({
                    workspaceId: workspace.id,
                    variantId: grantVariantId,
                    reason,
                  })
                )
              }}
              className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
            >
              Grant
            </Button>
          </div>

          {/* A real purchase, recorded against a payment taken out of band. The
              database requires the amount to match the section's price. */}
          <div className="flex flex-wrap items-end gap-2 border-t border-white/[0.06] pt-3">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40" htmlFor="purchase-amount">
                Purchase amount (minor units)
              </label>
              <input
                id="purchase-amount"
                value={purchaseAmount}
                onChange={(event) =>
                  setPurchaseAmount(event.target.value.replace(/[^\d]/g, ""))
                }
                inputMode="numeric"
                className={cn(inputClass, "w-32")}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                className="text-xs text-white/40"
                htmlFor="purchase-currency"
              >
                Currency
              </label>
              <input
                id="purchase-currency"
                value={purchaseCurrency}
                onChange={(event) =>
                  setPurchaseCurrency(event.target.value.toUpperCase())
                }
                maxLength={3}
                className={cn(inputClass, "w-20")}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                className="text-xs text-white/40"
                htmlFor="purchase-reference"
              >
                Reference
              </label>
              <input
                id="purchase-reference"
                value={purchaseReference}
                onChange={(event) => setPurchaseReference(event.target.value)}
                placeholder="Bank reference"
                className={cn(inputClass, "w-48")}
              />
            </div>

            <Button
              type="button"
              disabled={
                isPending ||
                !selectedWorkspace ||
                grantVariantId.length === 0 ||
                !/^\d+$/.test(purchaseAmount) ||
                purchaseReference.trim().length === 0 ||
                reason.trim().length === 0
              }
              onClick={() => {
                const workspace = selectedWorkspace
                if (!workspace) return

                run(() =>
                  recordMarketplacePurchase({
                    workspaceId: workspace.id,
                    variantId: grantVariantId,
                    amountMinor: Number(purchaseAmount),
                    currency: purchaseCurrency,
                    reference: purchaseReference,
                    reason,
                  })
                )
              }}
              className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
            >
              Record purchase
            </Button>
          </div>

          {results.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {results.map((workspace) => (
                <li key={workspace.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedWorkspace(workspace)}
                    aria-pressed={selectedWorkspace?.id === workspace.id}
                    className={cn(
                      "rounded-lg border px-3 py-1.5 text-xs transition-colors",
                      selectedWorkspace?.id === workspace.id
                        ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                        : "border-white/10 text-white/60 hover:bg-white/5 hover:text-white"
                    )}
                  >
                    {workspace.name}
                    <span className="ml-2 font-mono text-white/35">
                      {workspace.slug}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {grants.length === 0 ? (
          <p className="text-xs text-white/40">
            No sections have been granted or purchased yet.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {grants.map((grant) => (
              <li
                key={`${grant.workspaceId}-${grant.variantId}`}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="text-sm text-white/85">
                    {grant.workspaceName}{" "}
                    <Link
                      href={`/dashboard/${grant.workspaceSlug}`}
                      className="text-xs text-[#FF5C00] transition-opacity hover:opacity-80"
                    >
                      open
                    </Link>
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-white/40">
                    {grant.registryKey} · {grant.source}
                  </p>
                  {grant.reason && (
                    <p className="mt-0.5 text-xs text-white/35">
                      {grant.reason}
                    </p>
                  )}
                </div>

                <Button
                  type="button"
                  variant="outline"
                  disabled={isPending || reason.trim().length === 0}
                  title={
                    reason.trim().length === 0
                      ? "Type a reason above before revoking."
                      : undefined
                  }
                  onClick={() =>
                    run(() =>
                      revokeMarketplaceVariant({
                        workspaceId: grant.workspaceId,
                        variantId: grant.variantId,
                        reason,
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
      </section>
    </div>
  )
}
