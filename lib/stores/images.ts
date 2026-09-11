import { supabaseConfig } from "@/lib/supabase/config"

/**
 * Product image storage.
 *
 * Kept out of `actions.ts` because a `"use server"` module may only export async
 * functions, and both of these are needed synchronously — one in a Server
 * Component rendering a storefront, one in the uploader's validation.
 */

export const PRODUCT_IMAGES_BUCKET = "product-images"

/**
 * Hard ceiling for one product image: 1.5 MB.
 *
 * A platform decision rather than a plan feature. Plans carry a
 * `media.max_file_bytes` entitlement, but it can only make this tighter — a
 * storefront image is on the critical path of a page load, so no plan is
 * allowed to serve a heavier one.
 *
 * The same number is set as the bucket's `file_size_limit` in migration
 * 20260912000008, which is what makes it unbypassable: the browser uploads
 * straight to storage, so a client that lies about a file's size when asking
 * for a signed URL still gets rejected by storage itself.
 */
export const MAX_PRODUCT_IMAGE_BYTES = 1_572_864 // 1.5 * 1024 * 1024

/**
 * The limit that actually applies to a workspace.
 *
 * `null` means the plan sets no limit, in which case the platform cap is the
 * only constraint.
 */
export function effectiveImageLimit(planLimit: number | null): number {
  return planLimit === null
    ? MAX_PRODUCT_IMAGE_BYTES
    : Math.min(planLimit, MAX_PRODUCT_IMAGE_BYTES)
}

/**
 * Human-readable size, e.g. 1572864 -> "1.5 MB".
 *
 * Shared so the picker, the server action and any error message all quote the
 * same number the same way.
 */
export function formatImageSize(bytes: number): string {
  const mb = bytes / 1024 / 1024

  if (mb >= 1) {
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`
  }

  return `${Math.max(Math.round(bytes / 1024), 1)} KB`
}

/** MIME types the bucket accepts. Mirrored in the bucket's own configuration. */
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
 * Built from configuration rather than the storage client so Server Components
 * can render an image without constructing a Supabase client. The bucket is
 * public-read, so this needs no signing.
 */
export function productImageUrl(storagePath: string): string {
  return `${supabaseConfig.url}/storage/v1/object/public/${PRODUCT_IMAGES_BUCKET}/${storagePath}`
}

export function isAllowedImageType(
  contentType: string
): contentType is AllowedImageType {
  return (ALLOWED_IMAGE_TYPES as readonly string[]).includes(contentType)
}
