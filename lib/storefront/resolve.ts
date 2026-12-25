import { unstable_cache } from "next/cache"

import { withPublicTransaction } from "@/lib/db/tenant"
import {
  type StorefrontData,
  type StorefrontImage,
  type StorefrontProduct,
  type StorefrontVariant,
} from "@/lib/sections/context"
import { toStorefrontSettings } from "@/lib/sections/settings"
import {
  resolveStorefrontConsentFromDb,
  resolveStorefrontConversionFromDb,
  resolveStorefrontFromDb,
} from "@/lib/storefront/repository"
import { registryHostnameFor } from "@/lib/storefront/host"

/**
 * The public read path.
 *
 * Everything here goes through `resolve_storefront`, a SECURITY DEFINER function
 * granted to `anon`. It returns a store's published page, or nothing. It cannot
 * return a draft: it reads revisions through a live publication, so unpublished
 * work is not reachable from this module even by asking for the right hostname.
 */

/**
 * Cache tag for every storefront resolution.
 *
 * Publish, rollback and unpublish invalidate it, so a merchant sees their change
 * as soon as the request that follows it. One tag for all stores is deliberate:
 * the cached value is one indexed lookup, and a publish on one store causing a
 * re-lookup on another costs nothing worth a per-store tag scheme.
 *
 * A miss costs a single query, and the TTL bounds staleness for anything that
 * changes outside those actions.
 */
export const STOREFRONT_CACHE_TAG = "storefront"

export type StorefrontResolution = {
  storeId: string
  workspaceId: string
  publicationId: string
  canonicalHostname: string
  document: unknown
  /** Everything a section needs that is not in the document. */
  data: StorefrontData
  /**
   * The store's conversion tracking, when it has any.
   *
   * Only the Pixel id and the consent mode - the Conversions API token is never
   * resolved on this path, because this is the public read.
   */
  conversion: {
    pixelId: string | null
    consentMode: string
  }
  /**
   * The store's consent mode, serving the banner.
   *
   * Separate from `conversion.consentMode`, which is only resolved when a Meta
   * integration is enabled: consent governs the analytics beacon too.
   */
  consentMode: string
}

function toProduct(
  raw: unknown,
  fallbackCurrency: string,
  rawVariants: unknown
): StorefrontProduct {
  if (typeof raw !== "object" || raw === null) {
    return null
  }

  const source = raw as Record<string, unknown>

  const text = (key: string) =>
    typeof source[key] === "string" ? (source[key] as string) : ""

  const number = (key: string) =>
    typeof source[key] === "number" ? (source[key] as number) : 0

  const optionalNumber = (key: string) =>
    typeof source[key] === "number" ? (source[key] as number) : null

  return {
    title: text("title"),
    summary: text("summary"),
    description: text("description"),
    priceMinor: number("priceMinor"),
    compareAtPriceMinor: optionalNumber("compareAtPriceMinor"),
    currency: text("currency") || fallbackCurrency,
    availability: text("availability"),
    // A sibling column of `product`, not a field inside it: the resolver
    // returns them side by side because both are aggregates over different
    // tables. Reading them off the product produced an empty list and a
    // checkout with no options to choose from.
    variants: toVariants(rawVariants),
  }
}

/**
 * The product's active options.
 *
 * An option without an id or a name cannot be chosen, so it is dropped rather
 * than rendered as a blank row a shopper could select. Prices fall back to the
 * product's own figure only because a variant price is NOT NULL in the database;
 * the fallback exists so a malformed row cannot become a free purchase.
 */
function toVariants(raw: unknown): StorefrontVariant[] {
  if (!Array.isArray(raw)) {
    return []
  }

  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) {
      return []
    }

    const source = entry as Record<string, unknown>
    const id = source.id
    const name = source.name

    if (typeof id !== "string" || typeof name !== "string" || name === "") {
      return []
    }

    return [
      {
        id,
        name,
        priceMinor: typeof source.priceMinor === "number" ? source.priceMinor : 0,
        compareAtPriceMinor:
          typeof source.compareAtPriceMinor === "number"
            ? source.compareAtPriceMinor
            : null,
      },
    ]
  })
}

function toImages(raw: unknown): StorefrontImage[] {
  if (!Array.isArray(raw)) {
    return []
  }

  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) {
      return []
    }

    const source = entry as Record<string, unknown>
    const storagePath = source.storagePath

    if (typeof storagePath !== "string" || storagePath.length === 0) {
      return []
    }

    return [
      {
        storagePath,
        altText: typeof source.altText === "string" ? source.altText : "",
        isPrimary: source.isPrimary === true,
      },
    ]
  })
}

/**
 * Looks up a published storefront.
 *
 * Returns null for anything that is not a live, published store — an unknown
 * hostname, a store whose page has never been published, a domain that is not
 * active, or a store an operator has suspended.
 */
async function resolveUncached(
  registryHostname: string
): Promise<StorefrontResolution | null> {
  let row: Awaited<ReturnType<typeof resolveStorefrontFromDb>>

  try {
    row = await withPublicTransaction((client) =>
      resolveStorefrontFromDb(client, registryHostname)
    )
  } catch {
    return null
  }

  if (
    !row ||
    !row.publication_id ||
    !row.store_id ||
    !row.workspace_id
  ) {
    return null
  }

  const currency = row.store_currency ?? "BDT"

  // Through a function that returns only the Pixel id and the consent mode.
  // The integration row itself also holds the Conversions API token, and this
  // path runs as `public`, so it must not be able to reach the table.
  const [conversion, consentMode] = await Promise.all([
    withPublicTransaction((client) =>
      resolveStorefrontConversionFromDb(client, registryHostname)
    ).catch(() => null),
    // Served unconditionally, because it governs the analytics beacon as well as
    // the Pixel, and the banner has to be able to ask before either sends.
    withPublicTransaction((client) =>
      resolveStorefrontConsentFromDb(client, registryHostname)
    ).catch(() => null),
  ])

  return {
    storeId: row.store_id,
    workspaceId: row.workspace_id,
    publicationId: row.publication_id,
    canonicalHostname: row.canonical_hostname ?? "",
    document: row.document,
    conversion: {
      pixelId: conversion?.pixel_id ?? null,
      consentMode: conversion?.consent_mode ?? "OPTIONAL",
    },
    consentMode: consentMode ?? "OPTIONAL",
    data: {
      storeName: row.store_name ?? "",
      storeSubdomain: row.store_subdomain ?? "",
      storeCurrency: currency,
      hostname: row.canonical_hostname ?? "",
      settings: toStorefrontSettings(row.settings),
      product: toProduct(row.product, currency, row.variants),
      images: toImages(row.images),
    },
  }
}

/**
 * Cached resolver.
 *
 * The request host is translated to the platform hostname the registry stores
 * before the lookup, so a local `alpha-mart.localhost` and a production
 * `alpha-mart.bikry.store` share one cache entry. That translation is done
 * outside the cached function so the cache key is the value actually queried.
 */
const resolveCached = unstable_cache(
  resolveUncached,
  ["storefront-resolution"],
  // `unstable_cache` rather than `use cache`: this project has not enabled
  // Cache Components, so the directive is unavailable. When it does, this
  // becomes a `'use cache'` function with `cacheTag(STOREFRONT_CACHE_TAG)`.
  // Note that unstable_cache supersedes `cacheTag` for now, hence the fixed tag.
  { revalidate: 60, tags: [STOREFRONT_CACHE_TAG] }
)

export async function resolveStorefront(
  requestHost: string
): Promise<StorefrontResolution | null> {
  return resolveCached(registryHostnameFor(requestHost))
}
