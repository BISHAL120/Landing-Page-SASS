"use client"

import { SectionHeading, SectionShell } from "../section-shell"
import { useStorefrontData, useStorefrontTheme } from "../context"
import { orderedImages } from "@/lib/sections/context"
import { productImageUrl } from "@/lib/stores/images"
import type { GalleryGridProps } from "@/lib/sections/definitions/gallery-grid"

export function GalleryGridSection({ props }: { props: GalleryGridProps }) {
  const theme = useStorefrontTheme()
  const data = useStorefrontData()
  const images = orderedImages(data.images)

  if (images.length === 0) {
    return (
      <SectionShell background={props.background} spacing={props.spacing}>
        <SectionHeading heading={props.heading} />
        <p className="mt-4 text-sm" style={{ color: theme.textMuted }}>
          Add product images to fill this gallery.
        </p>
      </SectionShell>
    )
  }

  // A fixed column count that collapses to one on small screens. Written as a
  // style rather than a class because the count is data, and Tailwind cannot
  // generate a class from a runtime value.
  const columns = props.columns

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <SectionHeading heading={props.heading} />

      <ul
        className="mt-8 grid gap-4"
        style={{
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        }}
      >
        {images.map((image, index) => (
          <li
            key={image.storagePath}
            className="relative aspect-square overflow-hidden rounded-xl border"
            style={{ borderColor: theme.border }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={productImageUrl(image.storagePath)}
              alt={image.altText}
              loading={index === 0 ? "eager" : "lazy"}
              className="absolute inset-0 h-full w-full object-cover"
            />
          </li>
        ))}
      </ul>
    </SectionShell>
  )
}
