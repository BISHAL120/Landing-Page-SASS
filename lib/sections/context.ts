import type { StorefrontSettings } from "./settings"

/**
 * The data a rendered section can read.
 *
 * Passed as a value rather than fetched by each section, so the storefront makes
 * one query per request and the editor can render the same components from data
 * it already has.
 *
 * Shapes here are deliberately flat and already formatted-ready (minor units for
 * money) — sections do no database access and no currency maths beyond display.
 */

export type StorefrontImage = {
  storagePath: string
  altText: string
  isPrimary: boolean
}

export type StorefrontProduct = {
  title: string
  summary: string
  description: string
  priceMinor: number
  compareAtPriceMinor: number | null
  currency: string
  availability: string
} | null

export type StorefrontData = {
  storeName: string
  storeSubdomain: string
  storeCurrency: string
  /** The hostname this page is being served on. */
  hostname: string
  settings: StorefrontSettings
  product: StorefrontProduct
  images: StorefrontImage[]
}

export const EMPTY_SETTINGS: StorefrontSettings = {
  tagline: "",
  description: "",
  contactEmail: "",
  supportUrl: "",
  seoTitle: "",
  seoDescription: "",
}

/** Product images in display order, primary first. */
export function orderedImages(images: StorefrontImage[]): StorefrontImage[] {
  return [...images].sort((a, b) => {
    if (a.isPrimary === b.isPrimary) return 0
    return a.isPrimary ? -1 : 1
  })
}

/**
 * Sections that need an image fall back to the product's primary one, so a hero
 * looks complete without the merchant choosing anything.
 */
export function defaultImage(
  data: StorefrontData
): StorefrontImage | undefined {
  return orderedImages(data.images)[0]
}
