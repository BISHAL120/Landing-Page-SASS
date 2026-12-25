import { mediaObjectUrl } from "@/lib/media/keys"

/**
 * Product image rules.
 *
 * Kept out of `actions.ts` because a `"use server"` module may only export async
 * functions, and these are needed synchronously — one in a Server Component
 * rendering a storefront, one in the uploader's validation.
 */

/**
 * Hard ceiling for one product image: 1.5 MB.
 *
 * A platform decision rather than a plan feature. Plans carry a
 * `media.max_file_bytes` entitlement, but it can only make this tighter — a
 * storefront image is on the critical path of a page load, so no plan is
 * allowed to serve a heavier one.
 *
 * Enforced by `POST /api/v1/media/upload`, which is the media bucket's only
 * writer: the browser hands the bytes to the app rather than to storage, so the
 * endpoint is the one place this has to hold. `saveProduct` re-measures the
 * stored object before recording it, so a client that understates a length still
 * cannot get a heavier image attached to a product.
 */
export const MAX_PRODUCT_IMAGE_BYTES = 1_572_864 // 1.5 * 1024 * 1024

/**
 * The limit that actually applies to a workspace.
 *
 * `null` means the plan sets no limit, in which case the platform cap is the
 * only constraint. A plan limit can only tighten that cap. Anything that is
 * not a usable byte count fails closed at 0 (the same value `getLimit`
 * returns when the entitlement is not granted or cannot be read): a `NaN`
 * limit would otherwise slip past every `size > limit` comparison and turn
 * the upload ceiling into no ceiling at all.
 */
export function effectiveImageLimit(planLimit: number | null): number {
  if (planLimit === null) {
    return MAX_PRODUCT_IMAGE_BYTES
  }

  if (Number.isNaN(planLimit) || planLimit <= 0) {
    return 0
  }

  return Math.min(planLimit, MAX_PRODUCT_IMAGE_BYTES)
}

/**
 * Human-readable size, e.g. 1572864 -> "1.5 MB".
 *
 * Shared so the picker, the upload endpoint and any error message all quote the
 * same number the same way.
 */
export function formatImageSize(bytes: number): string {
  const mb = bytes / 1024 / 1024

  if (mb >= 1) {
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`
  }

  return `${Math.max(Math.round(bytes / 1024), 1)} KB`
}

/** MIME types the platform accepts, and the only ones the upload endpoint stores. */
export const ALLOWED_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
] as const

export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number]

/**
 * Public URL for an image object.
 *
 * Built from configuration rather than from a storage client, so Server
 * Components can render an image without constructing one. Objects are
 * public-read, so nothing is signed.
 */
export function productImageUrl(storagePath: string): string {
  return mediaObjectUrl(storagePath)
}

export function isAllowedImageType(
  contentType: string
): contentType is AllowedImageType {
  return (ALLOWED_IMAGE_TYPES as readonly string[]).includes(contentType)
}
