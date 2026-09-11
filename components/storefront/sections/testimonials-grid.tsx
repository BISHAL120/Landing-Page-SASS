"use client"

import { SectionHeading, SectionShell } from "../section-shell"
import { useStorefrontTheme } from "../context"
import type { TestimonialsGridProps } from "@/lib/sections/definitions/testimonials-grid"

export function TestimonialsGridSection({
  props,
}: {
  props: TestimonialsGridProps
}) {
  const theme = useStorefrontTheme()

  if (props.items.length === 0) {
    return (
      <SectionShell background={props.background} spacing={props.spacing}>
        <SectionHeading heading={props.heading} />
      </SectionShell>
    )
  }

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <SectionHeading heading={props.heading} />

      <ul className="mt-8 grid gap-5 sm:grid-cols-2">
        {props.items.map((item, index) => (
          <li
            key={`${item.author}-${index}`}
            className="flex flex-col gap-4 rounded-xl border p-6"
            style={{
              borderColor: theme.border,
              backgroundColor: theme.surfaceMuted,
            }}
          >
            <blockquote
              className="text-sm leading-relaxed"
              style={{ color: theme.textPrimary }}
            >
              &ldquo;{item.quote}&rdquo;
            </blockquote>

            <footer className="flex flex-col">
              <span
                className="text-sm font-medium"
                style={{ color: theme.textPrimary }}
              >
                {item.author}
              </span>

              {item.role && (
                <span className="text-xs" style={{ color: theme.textMuted }}>
                  {item.role}
                </span>
              )}
            </footer>
          </li>
        ))}
      </ul>
    </SectionShell>
  )
}
