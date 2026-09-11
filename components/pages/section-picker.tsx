"use client"

import { HugeiconsIcon } from "@hugeicons/react"
import { Add01Icon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { sectionsByCategory } from "@/lib/sections/registry"
import { sectionKey, type SectionInstance } from "@/lib/sections/types"
import { createInstance } from "@/lib/sections/starter"

/**
 * Adds a section to the page.
 *
 * Built from the registry, so a section added to the platform appears here with
 * no change to this file. Entitlement-gated sections are not implemented yet:
 * the registry has no entitlement key, so every published section is available
 * to every workspace. When premium sections arrive they belong here, shown
 * disabled with the reason rather than hidden — a merchant who cannot see a
 * section cannot decide they want it.
 */
export function SectionPicker({
  onAdd,
  disabled,
}: {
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
                {group.sections.map((definition) => (
                  <li
                    key={sectionKey(
                      definition.component,
                      definition.variant,
                      definition.version
                    )}
                  >
                    <button
                      type="button"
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
                      className="flex h-full w-full flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.02] p-4 text-left transition-colors hover:border-[#FF5C00]/40 hover:bg-white/[0.04]"
                    >
                      <span className="text-sm font-medium text-white">
                        {definition.name}
                      </span>
                      <span className="text-xs leading-relaxed text-white/45">
                        {definition.description}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
