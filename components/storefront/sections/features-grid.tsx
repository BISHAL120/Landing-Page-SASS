"use client"

import { SectionHeading, SectionShell } from "../section-shell"
import { useStorefrontTheme } from "../context"
import type { FeaturesGridProps } from "@/lib/sections/definitions/features-grid"

/**
 * Responsive column layouts for the 1-4 column setting. A runtime inline
 * `gridTemplateColumns` overrode every breakpoint and squeezed three columns
 * onto a phone, breaking words across lines; these static classes let the grid
 * collapse to one column on small screens.
 */
const FEATURE_GRID_COLUMNS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 md:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-2 md:grid-cols-4",
}

export function FeaturesGridSection({ props }: { props: FeaturesGridProps }) {
  const theme = useStorefrontTheme()

  if (props.items.length === 0) {
    return (
      <SectionShell background={props.background} spacing={props.spacing}>
        <SectionHeading heading={props.heading} subheading={props.subheading} />
      </SectionShell>
    )
  }

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <SectionHeading heading={props.heading} subheading={props.subheading} />

      <ul
        className={`mt-8 grid gap-6 ${
          FEATURE_GRID_COLUMNS[props.columns] ?? FEATURE_GRID_COLUMNS[3]
        }`}
      >
        {props.items.map((item, index) => (
          <li
            key={`${item.title}-${index}`}
            className="flex flex-col gap-2 rounded-xl border p-5"
            style={{
              borderColor: theme.border,
              backgroundColor: theme.surfaceMuted,
            }}
          >
            <h3
              className="font-heading text-base font-semibold"
              style={{ color: theme.textPrimary }}
            >
              {item.title}
            </h3>

            {item.description && (
              <p
                className="text-sm leading-relaxed"
                style={{ color: theme.textMuted }}
              >
                {item.description}
              </p>
            )}
          </li>
        ))}
      </ul>
    </SectionShell>
  )
}
