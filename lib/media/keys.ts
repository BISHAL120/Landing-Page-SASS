/**
 * Object keys in the media bucket.
 *
 * A key is `{workspaceId}/{storeId}/{uuid}.{ext}`. The workspace is the first
 * segment because it is the tenant boundary: `storage_workspace_id()` in the
 * database reads it to reject a path that belongs to another workspace, and the
 * delete path filters on it. The uuid makes a key unguessable and impossible to
 * collide, so two uploads of the same filename never overwrite each other.
 *
 * Kept apart from `lib/stores/images.ts` because it is the media layer's own
 * vocabulary - the storefront's URL builder is one consumer of it, not the owner.
 */

/**
 * Extension per accepted MIME type.
 *
 * Derived from the validated content type rather than the uploaded filename,
 * which is attacker-controlled and could otherwise land an `.html` or `.svg`
 * object in a publicly readable bucket.
 */
export const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/avif": "avif",
}

/**
 * Shape of a media key.
 *
 * Anchored at both ends and permissive only in the final segment, so a key with
 * a scheme, a traversal (`../`), a missing segment or a non-uuid tenant cannot
 * be written or read. The database's `storage_workspace_id` re-checks the first
 * segment independently.
 */
export const MEDIA_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9][A-Za-z0-9._-]*$/

export function isMediaKey(key: string): boolean {
  return MEDIA_KEY_PATTERN.test(key)
}

/**
 * Mints a key for one product image, or null for a type the platform does not
 * accept.
 *
 * The random name is generated here rather than accepted from the caller: a
 * client that could choose its own key could choose another tenant's prefix.
 */
export function productImageKey(
  workspaceId: string,
  storeId: string,
  contentType: string
): string | null {
  const extension = EXTENSION_BY_TYPE[contentType]

  if (!extension) {
    return null
  }

  return `${workspaceId}/${storeId}/${crypto.randomUUID()}.${extension}`
}

/**
 * Path the app itself serves media from.
 *
 * The fallback when no media host is configured, which is the normal state in
 * local development and on a preview deployment.
 */
export const APP_MEDIA_PATH = "/api/v1/media"

/**
 * Where a stored object is readable from.
 *
 * In a deployment this is the app's own media route (`NEXT_PUBLIC_MEDIA_BASE_URL`),
 * which reads the object through the R2 binding. It is deliberately not the
 * bucket's custom domain: this zone routes `*.bikry.store/*` to the Worker, and a
 * Worker route takes precedence over an R2 custom domain, so a media hostname
 * under it answers with the storefront's 404 rather than the object. A Cache Rule
 * on the media path is what keeps a cache hit from costing an invocation.
 *
 * Read inside the function rather than at module load so a test can vary it, and
 * so a relative fallback stays possible. Next inlines `NEXT_PUBLIC_*` in a client
 * bundle either way.
 *
 * A trailing slash is trimmed so a configured `https://example.com/media/` does
 * not produce a double slash.
 */
export function mediaBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_MEDIA_BASE_URL?.trim()

  return configured ? configured.replace(/\/+$/, "") : APP_MEDIA_PATH
}

/** Public URL for a stored object. The bucket is public-read, so nothing is signed. */
export function mediaObjectUrl(key: string): string {
  return `${mediaBaseUrl()}/${key}`
}
