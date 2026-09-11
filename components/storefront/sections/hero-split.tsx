"use client"

import { SectionButton, SectionHeading, SectionShell } from "../section-shell"
import { useStorefrontTheme } from "../context"
import { productImageUrl } from "@/lib/stores/images"
import { defaultImage } from "@/lib/sections/context"
import { useStorefrontData } from "../context"
import type { HeroSplitProps } from "@/lib/sections/definitions/hero-split"

export function HeroSplitSection({ props }: { props: HeroSplitProps }) {
  const theme = useStorefrontTheme()
  const data = useStorefrontData()

  // Falls back to the product's primary image so a hero is never half-empty
  // just because the merchant did not pick one.
  const chosen = props.imageStoragePath
    ? { storagePath: props.imageStoragePath, altText: props.imageAlt }
    : defaultImage(data)

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <div className="grid items-center gap-10 lg:grid-cols-2 lg:gap-14">
        <div className="flex flex-col gap-5">
          <SectionHeading
            eyebrow={props.eyebrow}
            heading={props.heading}
            subheading={props.subheading}
            level={1}
          />
          <SectionButton
            label={props.primaryCtaLabel}
            href={props.primaryCtaHref}
          />
        </div>

        {chosen && (
          <div
            className="relative aspect-4/3 w-full overflow-hidden rounded-2xl border"
            style={{
              borderColor: theme.border,
              backgroundColor: theme.surfaceMuted,
            }}
          >
            {/* A plain img rather than next/image: the storage host is
                environment-specific, so a static remotePattern is not possible,
                and a merchant's own upload is not worth an optimiser hop. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={productImageUrl(chosen.storagePath)}
              alt={chosen.altText}
              className="absolute inset-0 h-full w-full object-cover"
            />
          </div>
        )}
      </div>
    </SectionShell>
  )
}
