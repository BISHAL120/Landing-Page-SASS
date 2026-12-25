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

  // Responsive column classes (static so Tailwind emits them). A single image
  // takes one readable column instead of a third of the row with two empty
  // slots beside it.
  const columns = Math.min(Math.max(props.columns, 1), images.length)
  const gridClass =
    columns === 1
      ? "grid-cols-1 max-w-md"
      : columns === 2
        ? "grid-cols-1 sm:grid-cols-2"
        : columns === 3
          ? "grid-cols-1 sm:grid-cols-2 md:grid-cols-3"
          : "grid-cols-1 sm:grid-cols-2 md:grid-cols-4"

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <SectionHeading heading={props.heading} />

      <ul className={`mt-8 grid gap-4 ${gridClass}`}>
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
