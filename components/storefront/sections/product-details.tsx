"use client"

import { SectionButton, SectionShell } from "../section-shell"
import { ProductWhatsAppButton } from "../whatsapp-button"
import { useStorefrontData, useStorefrontTheme } from "../context"
import { formatPrice } from "@/lib/stores/schema"
import type { ProductDetailsProps } from "@/lib/sections/definitions/product-details"

/**
 * Availability is shown to the shopper, so the internal status labels are
 * translated rather than printed. DRAFT and ARCHIVED are never shown: a page
 * that is live should not advertise that its product is not.
 */
const AVAILABILITY_LABELS: Record<string, string> = {
  AVAILABLE: "In stock",
  SOLD_OUT: "Sold out",
}

export function ProductDetailsSection({
  props,
}: {
  props: ProductDetailsProps
}) {
  const theme = useStorefrontTheme()
  const data = useStorefrontData()
  const product = data.product

  if (!product) {
    // Nothing to sell yet. The merchant sees this in the preview and adds a
    // product; a shopper would only reach it if the page were published first.
    return (
      <SectionShell background={props.background} spacing={props.spacing}>
        <p className="text-sm" style={{ color: theme.textMuted }}>
          Add a product to show its details here.
        </p>
      </SectionShell>
    )
  }

  const availability = AVAILABILITY_LABELS[product.availability]

  // With options, the product's own price is only what the page advertises -
  // `create_order` prices from the chosen variant. Showing it as *the* price
  // would have the page disagree with the receipt, so it becomes the floor of a
  // range and the options are listed underneath.
  const variants = product.variants
  const hasVariants = variants.length > 0
  const lowestPrice = hasVariants
    ? Math.min(...variants.map((variant) => variant.priceMinor))
    : product.priceMinor

  const showCompareAt =
    props.showCompareAtPrice &&
    !hasVariants &&
    product.compareAtPriceMinor !== null &&
    product.compareAtPriceMinor > product.priceMinor

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <div className="flex flex-col gap-5">
        <h2
          className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl"
          style={{ color: theme.textPrimary }}
        >
          {props.heading || product.title}
        </h2>

        {product.summary && (
          <p className="text-base" style={{ color: theme.textMuted }}>
            {product.summary}
          </p>
        )}

        {props.showPrice && (
          <p className="flex flex-wrap items-baseline gap-3">
            <span
              className="font-heading text-3xl font-semibold"
              style={{ color: theme.textPrimary }}
            >
              {hasVariants && (
                <span className="text-base font-normal" style={{ color: theme.textMuted }}>
                  From{" "}
                </span>
              )}
              {formatPrice(lowestPrice, product.currency)}
            </span>

            {showCompareAt && (
              <span
                className="text-lg line-through"
                style={{ color: theme.textMuted }}
              >
                {formatPrice(product.compareAtPriceMinor!, product.currency)}
              </span>
            )}
          </p>
        )}

        {hasVariants && (
          <ul className="flex flex-wrap gap-2">
            {variants.map((variant) => (
              <li
                key={variant.id}
                className="rounded-lg border px-3 py-1.5 text-sm"
                style={{ borderColor: theme.border, color: theme.textMuted }}
              >
                {variant.name}
                <span className="ml-2" style={{ color: theme.textPrimary }}>
                  {formatPrice(variant.priceMinor, product.currency)}
                </span>
              </li>
            ))}
          </ul>
        )}

        {props.showAvailability && availability && (
          <p
            className="inline-flex w-fit items-center rounded-full border px-3 py-1 text-xs font-medium"
            style={{ borderColor: theme.border, color: theme.textMuted }}
          >
            {availability}
          </p>
        )}

        {props.showDescription && product.description && (
          <div
            className="max-w-2xl text-sm leading-relaxed whitespace-pre-line"
            style={{ color: theme.textMuted }}
          >
            {product.description}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <SectionButton label={props.ctaLabel} href={props.ctaHref} />
          <ProductWhatsAppButton />
        </div>
      </div>
    </SectionShell>
  )
}
