"use client"

import { SectionHeading, SectionShell } from "../section-shell"
import { useStorefrontTheme } from "../context"
import type { FaqAccordionProps } from "@/lib/sections/definitions/faq-accordion"

/**
 * Uses native <details>, which is keyboard accessible and expandable without
 * JavaScript. A richer accordion can replace this later without changing the
 * stored document.
 */
export function FaqAccordionSection({ props }: { props: FaqAccordionProps }) {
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

      <div className="mt-8 flex flex-col gap-3">
        {props.items.map((item, index) => (
          <details
            key={`${item.question}-${index}`}
            className="group rounded-xl border px-5 py-4"
            style={{
              borderColor: theme.border,
              backgroundColor: theme.surfaceMuted,
            }}
          >
            <summary
              className="cursor-pointer list-none rounded-md text-sm font-medium marker:hidden focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white/70"
              style={{ color: theme.textPrimary }}
            >
              <span className="flex items-center justify-between gap-4">
                {item.question}
                <span
                  aria-hidden="true"
                  className="text-lg leading-none transition-transform group-open:rotate-45"
                  style={{ color: theme.accent }}
                >
                  +
                </span>
              </span>
            </summary>

            <p
              className="mt-3 text-sm leading-relaxed whitespace-pre-line"
              style={{ color: theme.textMuted }}
            >
              {item.answer}
            </p>
          </details>
        ))}
      </div>
    </SectionShell>
  )
}
