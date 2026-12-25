"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { LockIcon, Search01Icon } from "@hugeicons/core-free-icons"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { CatalogEntry, MarketplaceAllowance } from "@/lib/marketplace/queries"
import { SECTION_CATEGORY_LABELS, type SectionCategory } from "@/lib/sections/types"
import { cn } from "@/lib/utils"

/**
 * The marketplace catalogue.
 *
 * Filtering happens here rather than in the query because the catalogue is one
 * page-sized list of compiled sections — a round trip per keystroke would buy
 * nothing.
 *
 * Nothing is added from this screen: a section only becomes useful on a page, so
 * every action leads to a page editor. What this screen answers is "what is
 * there, and what would it cost me".
 */

export type MarketplaceStore = {
  id: string
  name: string
}

function categoryLabel(category: string): string {
  return SECTION_CATEGORY_LABELS[category as SectionCategory] ?? category
}

function statusFor(entry: CatalogEntry): {
  label: string
  tone: "owned" | "available" | "locked"
  detail?: string
} {
  if (!entry.allowed) {
    switch (entry.reason) {
      case "PLAN_LIMIT_REACHED":
        return { label: "Not in your plan", tone: "locked" }
      case "PURCHASE_REQUIRED":
        return { label: "Paid — later phase", tone: "locked" }
      default:
        return { label: "Unavailable", tone: "locked" }
    }
  }

  if (entry.owned) {
    return {
      label: "In your library",
      tone: "owned",
      detail:
        entry.installedStoreIds.length > 0
          ? `${entry.installedStoreIds.length} in use`
          : undefined,
    }
  }

  if (entry.entitlementType === "PLAN") {
    return { label: "Included in your plan", tone: "available" }
  }

  return { label: "Free", tone: "available" }
}

export function CatalogBrowser({
  entries,
  stores,
  workspaceSlug,
  canEdit,
  allowance,
}: {
  entries: CatalogEntry[]
  stores: MarketplaceStore[]
  workspaceSlug: string
  canEdit: boolean
  allowance: MarketplaceAllowance
}) {
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState<string | null>(null)

  const categories = useMemo(
    () => [...new Set(entries.map((entry) => entry.category))],
    [entries]
  )

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()

    return entries.filter((entry) => {
      if (category && entry.category !== category) return false

      if (!needle) return true

      return (
        entry.name.toLowerCase().includes(needle) ||
        (entry.description ?? "").toLowerCase().includes(needle) ||
        entry.tags.some((tag) => tag.toLowerCase().includes(needle))
      )
    })
  }, [entries, query, category])

  const storeNames = useMemo(
    () => new Map(stores.map((store) => [store.id, store.name])),
    [stores]
  )

  const editorHref =
    stores.length > 0
      ? `/dashboard/${workspaceSlug}/stores/${stores[0]!.id}/editor`
      : `/dashboard/${workspaceSlug}/stores/new`

  const actionLabel = stores.length > 0 ? "Open a page editor" : "Create a store"

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#121212] px-4 py-3">
        <p className="text-sm text-white/60">
          {allowance.failed ? (
            <>
              Your plan&rsquo;s included sections could not be read just now. Free
              sections are still available.
            </>
          ) : allowance.hardLimit === null ? (
            <>
              Your plan includes <span className="text-white">unlimited</span>{" "}
              premium sections.
            </>
          ) : allowance.hardLimit === 0 ? (
            <>
              Premium sections are not included in your plan. Free sections are
              available on every plan.
            </>
          ) : (
            <>
              <span className="text-white">{allowance.used}</span> of{" "}
              <span className="text-white">{allowance.hardLimit}</span>{" "}
              plan-included premium sections used
              {allowance.remaining !== null && (
                <>
                  {" · "}
                  <span className="text-[#FF5C00]">
                    {allowance.remaining} left
                  </span>
                </>
              )}
              .
            </>
          )}
        </p>

        <Link
          href={`/dashboard/${workspaceSlug}/marketplace/library`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          Your library
        </Link>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <HugeiconsIcon
            icon={Search01Icon}
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-white/45"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search sections"
            className="h-9 w-56 rounded-lg border border-white/10 bg-white/[0.02] pl-9 pr-3 text-sm text-white placeholder:text-white/50 focus-visible:border-[#FF5C00]/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
          />
        </div>

        <button
          type="button"
          onClick={() => setCategory(null)}
          aria-pressed={category === null}
          className={cn(
            "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]",
            category === null
              ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
              : "border-white/10 text-white/60 hover:bg-white/5 hover:text-white"
          )}
        >
          All
        </button>

        {categories.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => setCategory(value)}
            aria-pressed={category === value}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]",
              category === value
                ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                : "border-white/10 text-white/60 hover:bg-white/5 hover:text-white"
            )}
          >
            {categoryLabel(value)}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            Nothing matches
          </h2>
          <p className="max-w-md text-sm text-white/50">
            Try a different search or clear the category filter.
          </p>
        </div>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((entry) => {
            const status = statusFor(entry)
            const usedOn = entry.installedStoreIds
              .map((id) => storeNames.get(id))
              .filter((name): name is string => Boolean(name))

            return (
              <li
                key={entry.variantId}
                className="flex h-full flex-col gap-3 rounded-xl border border-white/10 bg-[#121212] p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-semibold text-white">
                      {entry.name}
                    </h2>
                    <p className="mt-0.5 text-xs text-white/55">
                      {categoryLabel(entry.category)}
                    </p>
                  </div>

                  <Badge
                    variant="outline"
                    className={cn(
                      "shrink-0 border-white/15",
                      status.tone === "owned" && "text-emerald-400",
                      status.tone === "available" && "text-white/70",
                      status.tone === "locked" && "text-amber-300"
                    )}
                  >
                    {status.tone === "locked" && (
                      <HugeiconsIcon icon={LockIcon} className="size-3" />
                    )}
                    {status.label}
                  </Badge>
                </div>

                {entry.description && (
                  <p className="text-xs leading-relaxed text-white/50">
                    {entry.description}
                  </p>
                )}

                {usedOn.length > 0 && (
                  <p className="text-xs text-white/55">
                    On {usedOn.join(", ")}
                  </p>
                )}

                {entry.drift && (
                  <p className="text-xs text-amber-300/80">
                    This section is no longer part of the platform build.
                  </p>
                )}

                {/* One action, and for a section the workspace cannot use it is
                    an explanation rather than a dead button. */}
                {entry.allowed ? (
                  canEdit ? (
                    <Button
                      asChild
                      variant="outline"
                      className="mt-auto h-9 w-fit rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
                    >
                      <Link href={editorHref}>{actionLabel}</Link>
                    </Button>
                  ) : (
                    <p className="mt-auto text-xs text-white/55">
                      Ask an owner or admin to add it.
                    </p>
                  )
                ) : (
                  <p className="mt-auto text-xs text-white/55">
                    {entry.reason === "PURCHASE_REQUIRED"
                      ? "Paid sections arrive in a later phase."
                      : "A higher plan includes this section."}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
