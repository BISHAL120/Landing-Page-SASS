"use client"

import { HugeiconsIcon } from "@hugeicons/react"
import { Add01Icon, LockIcon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import type { SectionAccess } from "@/lib/marketplace/queries"
import { sectionsByCategory } from "@/lib/sections/registry"
import { sectionKey, type SectionInstance } from "@/lib/sections/types"
import { createInstance } from "@/lib/sections/starter"

/**
 * Adds a section to the page.
 *
 * Built from the registry, so a section added to the platform appears here with
 * no change to this file. Availability comes from the marketplace catalogue,
 * which the editor page resolves on the server: a section the workspace cannot
 * use is shown **disabled with its reason rather than hidden**, because a
 * merchant who cannot see a section cannot decide they want it.
 *
 * A section with no catalogue entry is available. That is the same default the
 * install gate uses, and it is what keeps a section usable in the window between
 * the code merging and the catalogue being synced.
 */
function lockedLabel(access: SectionAccess): string {
  switch (access.reason) {
    case "PLAN_LIMIT_REACHED":
      return "Not included in your plan"
    case "PURCHASE_REQUIRED":
      return "Paid sections arrive in a later phase"
    case "NOT_PUBLISHED":
      return "Not available"
    default:
      return "Not available"
  }
}

export function SectionPicker({
  catalog,
  onAdd,
  disabled,
}: {
  /** Install state per registry key. Missing means available. */
  catalog: Record<string, SectionAccess>
  onAdd: (instance: SectionInstance) => void
  disabled?: boolean
}) {
  const groups = sectionsByCategory()

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          disabled={disabled}
          className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
        >
          <HugeiconsIcon icon={Add01Icon} className="size-4" />
          Add section
        </Button>
      </DialogTrigger>

      <DialogContent className="max-h-[80vh] overflow-y-auto border-white/10 bg-[#121212] text-white sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-white">
            Add a section
          </DialogTitle>
          <DialogDescription className="text-sm text-white/50">
            Sections are added to the end of the page. You can reorder them
            afterwards.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-6">
          {groups.map((group) => (
            <section key={group.category} className="flex flex-col gap-3">
              <h3 className="text-xs font-medium tracking-wide text-white/40 uppercase">
                {group.label}
              </h3>

              <ul className="grid gap-2 sm:grid-cols-2">
                {group.sections.map((definition) => {
                  const key = sectionKey(
                    definition.component,
                    definition.variant,
                    definition.version
                  )
                  const access = catalog[key]
                  const locked = access ? !access.allowed : false
                  // Available, but only by spending one of the plan's included
                  // premium sections. Said plainly here so the count on the
                  // marketplace screen is not a surprise.
                  const usesIncluded =
                    access?.allowed === true &&
                    access.entitlementType === "PLAN" &&
                    !access.owned

                  return (
                    <li key={key}>
                      <button
                        type="button"
                        disabled={locked}
                        aria-disabled={locked}
                        onClick={() => {
                          const instance = createInstance(
                            definition.component,
                            definition.variant,
                            definition.version
                          )

                          if (instance) {
                            onAdd(instance)
                          }
                        }}
                        className={
                          locked
                            ? "flex h-full w-full cursor-not-allowed flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.02] p-4 text-left opacity-60"
                            : "flex h-full w-full flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.02] p-4 text-left transition-colors hover:border-[#FF5C00]/40 hover:bg-white/[0.04]"
                        }
                      >
                        <span className="flex items-center gap-1.5 text-sm font-medium text-white">
                          {locked && (
                            <HugeiconsIcon
                              icon={LockIcon}
                              className="size-3.5 shrink-0 text-white/40"
                            />
                          )}
                          {definition.name}
                        </span>
                        <span className="text-xs leading-relaxed text-white/45">
                          {definition.description}
                        </span>

                        {locked && access && (
                          <span className="mt-1 text-xs font-medium text-amber-300/80">
                            {lockedLabel(access)}
                          </span>
                        )}

                        {usesIncluded && (
                          <span className="mt-1 text-xs font-medium text-[#FF5C00]">
                            Uses one included section
                          </span>
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
