"use client"

import { SectionHeading, SectionShell } from "../section-shell"
import { useStorefrontTheme } from "../context"
import type { FeaturesGridProps } from "@/lib/sections/definitions/features-grid"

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
        className="mt-8 grid gap-6"
        style={{
          gridTemplateColumns: `repeat(${props.columns}, minmax(0, 1fr))`,
        }}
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
