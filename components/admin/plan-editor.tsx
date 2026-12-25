"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import {
  savePlan,
  type PlanEntitlementsInput,
  type PlanPriceInput,
} from "@/lib/admin/actions"
import type { AdminFeature, AdminPlan } from "@/lib/admin/queries"

/**
 * The plan editor.
 *
 * Saving publishes a **new version** of the plan rather than editing the current
 * one, because a subscription names the version it agreed to and rewriting that
 * would silently change what every merchant on the plan was promised. The
 * checkbox decides whether the workspaces already on this plan move to the new
 * version - on by default, so that saving feels like editing.
 *
 * Entitlements are edited as three states rather than two: not granted, a value,
 * or unlimited. The database spells unlimited as SQL NULL and "not granted" as an
 * absent row, and collapsing those would make it impossible to express "this plan
 * has no ceiling" versus "this plan does not include it".
 */

type EntitlementDraft = {
  granted: boolean
  unlimited: boolean
  value: string
}

function toDraft(plan: AdminPlan, features: AdminFeature[]): Record<string, EntitlementDraft> {
  const draft: Record<string, EntitlementDraft> = {}

  for (const feature of features) {
    const has = Object.prototype.hasOwnProperty.call(plan.entitlements, feature.key)
    const raw = has ? plan.entitlements[feature.key] : undefined

    draft[feature.key] = {
      granted: has,
      unlimited: has && raw === null,
      value:
        typeof raw === "string"
          ? raw
          : typeof raw === "number" || typeof raw === "boolean"
            ? String(raw)
            : "",
    }
  }

  return draft
}

export function PlanEditor({
  plan,
  features,
}: {
  plan: AdminPlan
  features: AdminFeature[]
}) {
  const router = useRouter()
  const [name, setName] = useState(plan.name)
  const [description, setDescription] = useState(plan.description ?? "")
  const [sortOrder, setSortOrder] = useState(String(plan.sortOrder))
  const [prices, setPrices] = useState<PlanPriceInput[]>(
    // BDT, matching the column default and the rest of the catalogue. A USD
    // default here was how a second active currency would creep back in.
    plan.prices.length > 0
      ? plan.prices
      : [{ currency: "BDT", interval: "MONTHLY", amountMinor: 0 }]
  )
  const [draft, setDraft] = useState<Record<string, EntitlementDraft>>(() =>
    toDraft(plan, features)
  )
  const [applyToSubscribers, setApplyToSubscribers] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Snapshotted at submit time. Reading it back off `plan.version` after
  // `router.refresh()` reports the version *after* the one just written.
  const [savedVersion, setSavedVersion] = useState<number | null>(null)
  const [isPending, startTransition] = useTransition()

  const update = (key: string, patch: Partial<EntitlementDraft>) => {
    setDraft((current) => ({ ...current, [key]: { ...current[key], ...patch } }))
  }

  const buildEntitlements = (): PlanEntitlementsInput => {
    const payload: PlanEntitlementsInput = {}

    for (const feature of features) {
      const entry = draft[feature.key]

      if (!entry?.granted) {
        continue
      }

      if (entry.unlimited) {
        payload[feature.key] = null
        continue
      }

      if (feature.valueType === "BOOLEAN") {
        payload[feature.key] = entry.value === "true"
        continue
      }

      // An ENUM entitlement is a name, not a number. `Number("pro")` would write
      // 0 over the stored value and silently change what the plan grants.
      if (feature.valueType === "ENUM") {
        payload[feature.key] = entry.value.trim()
        continue
      }

      const parsed = Number(entry.value)
      payload[feature.key] = Number.isFinite(parsed) ? parsed : 0
    }

    return payload
  }

  const submit = () => {
    setError(null)
    setSavedVersion(null)

    const nextVersion = (plan.version ?? 0) + 1

    startTransition(async () => {
      const result = await savePlan({
        planId: plan.id,
        name,
        description,
        sortOrder: Number(sortOrder) || 0,
        prices,
        entitlements: buildEntitlements(),
        applyToSubscribers,
      })

      if (!result.ok) {
        setError(result.error)
        return
      }

      setSavedVersion(nextVersion)
      router.refresh()
    })
  }

  const limits = features.filter((feature) => feature.isMetered)
  const included = features.filter((feature) => !feature.isMetered)

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Details
        </h2>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-2">
            <span className="text-sm text-white/50">Name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              className="h-10 rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white focus-visible:border-[#FF5C00] focus-visible:outline-none"
            />
          </label>

          <label className="flex flex-col gap-2">
            <span className="text-sm text-white/50">Sort order</span>
            <input
              value={sortOrder}
              onChange={(event) => setSortOrder(event.target.value)}
              inputMode="numeric"
              className="h-10 rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white focus-visible:border-[#FF5C00] focus-visible:outline-none"
            />
          </label>
        </div>

        <label className="flex flex-col gap-2">
          <span className="text-sm text-white/50">Description</span>
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={2}
            maxLength={300}
            className="rounded-lg border border-white/15 bg-white/[0.03] px-3 py-2 text-sm text-white focus-visible:border-[#FF5C00] focus-visible:outline-none"
          />
        </label>
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Price
        </h2>

        <p className="text-xs text-white/40">
          In minor units — 290000 is ৳2,900.00. A free plan is 0.
        </p>

        {prices.map((price, index) => (
          <div key={index} className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-2">
              <span className="text-sm text-white/50">Currency</span>
              <input
                value={price.currency}
                onChange={(event) =>
                  setPrices((current) =>
                    current.map((entry, i) =>
                      i === index ? { ...entry, currency: event.target.value.toUpperCase() } : entry
                    )
                  )
                }
                maxLength={3}
                className="h-10 w-24 rounded-lg border border-white/15 bg-white/[0.03] px-3 font-mono text-sm text-white focus-visible:border-[#FF5C00] focus-visible:outline-none"
              />
            </label>

            <label className="flex flex-col gap-2">
              <span className="text-sm text-white/50">Interval</span>
              <select
                value={price.interval}
                onChange={(event) =>
                  setPrices((current) =>
                    current.map((entry, i) =>
                      i === index ? { ...entry, interval: event.target.value } : entry
                    )
                  )
                }
                className="h-10 rounded-lg border border-white/15 bg-[#121212] px-3 text-sm text-white focus-visible:border-[#FF5C00] focus-visible:outline-none"
              >
                <option value="MONTHLY">Monthly</option>
                <option value="YEARLY">Yearly</option>
              </select>
            </label>

            <label className="flex flex-col gap-2">
              <span className="text-sm text-white/50">Amount</span>
              <input
                value={price.amountMinor}
                onChange={(event) =>
                  setPrices((current) =>
                    current.map((entry, i) =>
                      i === index
                        ? { ...entry, amountMinor: Number(event.target.value) || 0 }
                        : entry
                    )
                  )
                }
                inputMode="numeric"
                className="h-10 w-32 rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white focus-visible:border-[#FF5C00] focus-visible:outline-none"
              />
            </label>
          </div>
        ))}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Limits
        </h2>

        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {limits.map((feature) => (
            <EntitlementRow
              key={feature.key}
              feature={feature}
              entry={draft[feature.key]}
              onChange={(patch) => update(feature.key, patch)}
            />
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Included features
        </h2>

        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {included.map((feature) => (
            <EntitlementRow
              key={feature.key}
              feature={feature}
              entry={draft[feature.key]}
              onChange={(patch) => update(feature.key, patch)}
            />
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-4">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={applyToSubscribers}
            onChange={(event) => setApplyToSubscribers(event.target.checked)}
            className="mt-0.5 size-4"
            style={{ accentColor: "#FF5C00" }}
          />
          <span>
            <span className="text-sm text-white/80">
              Move existing workspaces onto this version
            </span>
            <span className="mt-1 block text-xs text-white/40">
              {plan.subscribers === 0
                ? "No workspaces are on this plan yet."
                : `${plan.subscribers} workspace(s) are on this plan. Untick to leave them on the terms they already have — the new version still applies to anyone who signs up from now on.`}
            </span>
          </span>
        </label>

        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}

        {savedVersion !== null && !error && (
          <p className="text-sm text-emerald-400">
            Saved as version {savedVersion}.
          </p>
        )}

        <Button
          type="button"
          disabled={isPending}
          onClick={submit}
          className="h-10 w-fit rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
        >
          {isPending ? "Saving…" : "Save plan"}
        </Button>

        <p className="text-xs text-white/35">
          Saving publishes a new version. Previous versions are kept, so what this
          plan promised before is never lost.
        </p>
      </section>
    </div>
  )
}

function EntitlementRow({
  feature,
  entry,
  onChange,
}: {
  feature: AdminFeature
  entry: EntitlementDraft | undefined
  onChange: (patch: Partial<EntitlementDraft>) => void
}) {
  if (!entry) {
    return null
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <label className="flex min-w-0 items-start gap-3">
        <input
          type="checkbox"
          checked={entry.granted}
          onChange={(event) => onChange({ granted: event.target.checked })}
          className="mt-0.5 size-4 shrink-0"
          style={{ accentColor: "#FF5C00" }}
        />
        <span className="min-w-0">
          <span className="block truncate text-sm text-white/80">
            {feature.name}
          </span>
          <span className="block font-mono text-xs text-white/35">
            {feature.key}
            {feature.unit ? ` · ${feature.unit}` : ""}
          </span>
        </span>
      </label>

      {entry.granted && (
        <div className="flex items-center gap-3">
          {feature.valueType === "BOOLEAN" ? (
            <select
              value={entry.value === "true" ? "true" : "false"}
              onChange={(event) => onChange({ value: event.target.value })}
              aria-label={`Value for ${feature.name}`}
              className="h-9 rounded-lg border border-white/15 bg-[#0a0a0a] px-3 text-sm text-white focus-visible:border-[#FF5C00] focus-visible:outline-none"
            >
              <option value="true">Included</option>
              <option value="false">Not included</option>
            </select>
          ) : feature.valueType === "ENUM" ? (
            <input
              value={entry.value}
              onChange={(event) => onChange({ value: event.target.value })}
              placeholder="Value"
              aria-label={`Value for ${feature.name}`}
              className="h-9 w-40 rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:outline-none"
            />
          ) : (
            <>
              <input
                value={entry.value}
                onChange={(event) => onChange({ value: event.target.value })}
                disabled={entry.unlimited}
                inputMode="numeric"
                aria-label={`Value for ${feature.name}`}
                className="h-9 w-32 rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white disabled:opacity-40 focus-visible:border-[#FF5C00] focus-visible:outline-none"
              />
              <label className="flex items-center gap-2 text-xs text-white/50">
                <input
                  type="checkbox"
                  checked={entry.unlimited}
                  onChange={(event) => onChange({ unlimited: event.target.checked })}
                  className="size-3.5"
                  style={{ accentColor: "#FF5C00" }}
                />
                Unlimited
              </label>
            </>
          )}
        </div>
      )}
    </li>
  )
}
