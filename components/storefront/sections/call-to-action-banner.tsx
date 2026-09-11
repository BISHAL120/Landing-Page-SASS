"use client"

import { SectionButton, SectionHeading, SectionShell } from "../section-shell"
import type { CallToActionBannerProps } from "@/lib/sections/definitions/call-to-action-banner"

export function CallToActionBannerSection({
  props,
}: {
  props: CallToActionBannerProps
}) {
  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <div className="flex flex-col items-center gap-6 text-center">
        <SectionHeading
          heading={props.heading}
          subheading={props.description}
          align="center"
        />
        <SectionButton
          label={props.ctaLabel}
          href={props.ctaHref}
          align="center"
        />
      </div>
    </SectionShell>
  )
}
