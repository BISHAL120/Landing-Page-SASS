"use client"

import { SectionButton, SectionHeading, SectionShell } from "../section-shell"
import { useStorefrontData, useStorefrontTheme } from "../context"
import { defaultImage } from "@/lib/sections/context"
import { productImageUrl } from "@/lib/stores/images"
import type { HeroCenteredProps } from "@/lib/sections/definitions/hero-centered"

export function HeroCenteredSection({ props }: { props: HeroCenteredProps }) {
  const theme = useStorefrontTheme()
  const data = useStorefrontData()

  const chosen = props.imageStoragePath
    ? { storagePath: props.imageStoragePath, altText: props.imageAlt }
    : defaultImage(data)

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <div className="flex flex-col gap-5">
        <SectionHeading
          eyebrow={props.eyebrow}
          heading={props.heading}
          subheading={props.subheading}
          align={props.alignment}
          level={1}
        />
        <SectionButton
          label={props.primaryCtaLabel}
          href={props.primaryCtaHref}
          align={props.alignment}
        />
      </div>

      {chosen && (
        <div
          className="relative mt-12 aspect-16/9 w-full overflow-hidden rounded-2xl border"
          style={{
            borderColor: theme.border,
            backgroundColor: theme.surfaceMuted,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={productImageUrl(chosen.storagePath)}
            alt={chosen.altText}
            className="absolute inset-0 h-full w-full object-cover"
          />
        </div>
      )}
    </SectionShell>
  )
}
