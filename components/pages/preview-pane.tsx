"use client"

import { memo, useState } from "react"

import {
  StorefrontDataProvider,
  StorefrontThemeProvider,
} from "@/components/storefront/context"
import { SectionRenderer } from "@/components/storefront/section-renderer"
import { cn } from "@/lib/utils"
import type { StorefrontData } from "@/lib/sections/context"
import type { ResolvedSection } from "@/lib/sections/validate"

/**
 * Live preview of the draft.
 *
 * Renders the same components the storefront does, from the same document
 * validation, so what the merchant sees here is what publishing will produce.
 * The only difference is the surrounding chrome: this pane sits on the
 * dashboard's background rather than the storefront's.
 *
 * It takes the already-resolved sections rather than the document because the
 * editor has to validate anyway to show its issue list. Validating again here
 * meant the whole document was parsed twice on every keystroke — and on a long
 * page that is the most expensive thing the editor does.
 *
 * Memoised for the same reason: the surrounding editor re-renders on every
 * keystroke for its own state, and re-rendering the entire storefront tree when
 * nothing in this pane changed is pure waste.
 *
 * Widths are a fixed set rather than free resize — three honest breakpoints are
 * more useful than an arbitrary drag, and the layout is built to those.
 */

const WIDTHS = [
  { id: "desktop", label: "Desktop", className: "w-full" },
  { id: "tablet", label: "Tablet", className: "w-[834px] max-w-full" },
  { id: "mobile", label: "Mobile", className: "w-[390px] max-w-full" },
] as const

type WidthId = (typeof WIDTHS)[number]["id"]

export const PreviewPane = memo(function PreviewPane({
  sections,
  data,
}: {
  sections: ResolvedSection[]
  data: StorefrontData
}) {
  const [width, setWidth] = useState<WidthId>("desktop")

  const active = WIDTHS.find((entry) => entry.id === width) ?? WIDTHS[0]

  return (
    <div className="flex flex-col gap-3 lg:h-[var(--editor-pane-height)] lg:min-w-0 lg:flex-1">
      {/* Outside the scrolling frame, level with the Sections header on the
          left so the two line up. It controls what you are looking at, so it
          stays put while a long preview scrolls past. */}
      <div className="flex shrink-0 items-center justify-between gap-4">
        <h2 className="text-xs font-medium tracking-wide text-white/40 uppercase">
          Preview
        </h2>

        <div
          role="group"
          aria-label="Preview width"
          className="flex items-center gap-0.5 rounded-lg border border-white/10 p-0.5"
        >
          {WIDTHS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => setWidth(entry.id)}
              aria-pressed={entry.id === width}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs transition-colors",
                entry.id === width
                  ? "bg-[#FF5C00]/15 text-[#FF5C00]"
                  : "text-white/50 hover:bg-white/5 hover:text-white"
              )}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      {/* The device width is applied to the frame itself, not to a column inside
          a full-width frame. A narrow device shows a genuinely smaller viewport,
          so what you see is what that device would render — rather than a
          phone-width strip marooned in a desktop-sized box.

          The frame is the scroll container. `min-h-0` is what lets it shrink
          below its content so the overflow happens here, inside the pane,
          instead of stretching the pane past its own height. */}
      <div className="flex min-h-0 justify-center lg:flex-1">
        <div
          className={cn(
            "scrollbar-none overflow-y-auto rounded-xl border border-white/10 bg-[#0a0a0a] transition-[width] duration-200",
            active.className
          )}
        >
          <StorefrontThemeProvider>
            <StorefrontDataProvider data={data}>
              <article className="text-white">
                {sections.map((section) => (
                  <SectionRenderer
                    key={section.instanceId}
                    section={section}
                  />
                ))}
              </article>
            </StorefrontDataProvider>
          </StorefrontThemeProvider>
        </div>
      </div>
    </div>
  )
})
