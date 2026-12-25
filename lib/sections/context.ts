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

/**
 * One purchasable option of a product.
 *
 * Options carry their own prices, so the product's own `priceMinor` is not what
 * a shopper pays when these exist - it is the figure the page advertises, and
 * `create_order` refuses an order that does not name one.
 */
export type StorefrontVariant = {
  id: string
  name: string
  priceMinor: number
  compareAtPriceMinor: number | null
}

export type StorefrontProduct = {
  title: string
  summary: string
  description: string
  priceMinor: number
  compareAtPriceMinor: number | null
  currency: string
  availability: string
  /** Active options only. Empty when the product is bought outright. */
  variants: StorefrontVariant[]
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
  whatsappNumber: "",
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
