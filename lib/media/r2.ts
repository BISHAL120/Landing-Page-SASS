import { getCloudflareContext } from "@opennextjs/cloudflare"

/**
 * The media bucket.
 *
 * The binding is resolved rather than imported: in production the OpenNext worker
 * supplies it, and under a unit test or a script there is none at all. Both are
 * normal, so a missing binding is a fallback rather than an exception - the same
 * posture as the queue producer in `lib/events/queue.ts`.
 *
 * Typed here rather than with `@cloudflare/workers-types`, which the app does not
 * depend on: this is the whole of the R2 API the app uses, and a local type that
 * small is easier to keep honest than a global one.
 */

export type MediaObjectHead = {
  size: number
  contentType: string | null
  etag: string
}

export type MediaObjectBody = MediaObjectHead & {
  body: ReadableStream
}

type R2LikeObject = {
  size: number
  httpEtag: string
  httpMetadata?: { contentType?: string }
}

type MediaBucket = {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: {
      httpMetadata?: { contentType?: string; cacheControl?: string }
      customMetadata?: Record<string, string>
    }
  ): Promise<unknown>
  head(key: string): Promise<R2LikeObject | null>
  get(key: string): Promise<(R2LikeObject & { body: ReadableStream }) | null>
  delete(keys: string | string[]): Promise<void>
}

async function mediaBucket(): Promise<MediaBucket | null> {
  try {
    const { env } = await getCloudflareContext({ async: true })

    return (env as { MEDIA_BUCKET?: MediaBucket }).MEDIA_BUCKET ?? null
  } catch {
    // No Worker context: a unit test, a script, or `next dev` without the
    // platform proxy. Callers decide what a missing bucket means for them.
    return null
  }
}

/** Whether the app can reach the media bucket at all. */
export async function mediaStorageConfigured(): Promise<boolean> {
  return (await mediaBucket()) !== null
}

export type PutMediaResult =
  | { ok: true }
  /** No binding: a configuration fault, not a failed upload. */
  | { ok: false; reason: "unavailable" }
  /** The bucket rejected the write. */
  | { ok: false; reason: "failed" }

/**
 * Writes one object.
 *
 * `cacheControl` is set on the object itself rather than left to the caller's
 * response headers, because in production these bytes are served by the R2
 * custom domain and never pass through this app. Every key carries a uuid, so an
 * object is never rewritten at a key and the year-long cache is safe.
 */
export async function putMediaObject(
  key: string,
  bytes: ArrayBuffer | Uint8Array,
  options: { contentType: string; customMetadata?: Record<string, string> }
): Promise<PutMediaResult> {
  const bucket = await mediaBucket()

  if (!bucket) {
    return { ok: false, reason: "unavailable" }
  }

  try {
    await bucket.put(key, bytes, {
      httpMetadata: {
        contentType: options.contentType,
        cacheControl: "public, max-age=31536000, immutable",
      },
      customMetadata: options.customMetadata,
    })

    return { ok: true }
  } catch (error) {
    console.error("[media] put failed:", error)

    return { ok: false, reason: "failed" }
  }
}

/**
 * The object's real size and content type, or null when it is not there.
 *
 * This is what makes the recorded size trustworthy: the client declares a size
 * when it uploads, and this reads what actually landed before any row is
 * written. Null covers both "no such object" and "no binding" - both mean the
 * save cannot be verified, which is a refusal either way.
 */
export async function headMediaObject(
  key: string
): Promise<MediaObjectHead | null> {
  const bucket = await mediaBucket()

  if (!bucket) {
    return null
  }

  try {
    const object = await bucket.head(key)

    if (!object) {
      return null
    }

    return {
      size: object.size,
      contentType: object.httpMetadata?.contentType ?? null,
      etag: object.httpEtag,
    }
  } catch (error) {
    console.error("[media] head failed:", error)

    return null
  }
}

/** Reads one object, for the app-hosted media route. */
export async function getMediaObject(
  key: string
): Promise<MediaObjectBody | null> {
  const bucket = await mediaBucket()

  if (!bucket) {
    return null
  }

  try {
    const object = await bucket.get(key)

    if (!object) {
      return null
    }

    return {
      size: object.size,
      contentType: object.httpMetadata?.contentType ?? null,
      etag: object.httpEtag,
      body: object.body,
    }
  } catch (error) {
    console.error("[media] get failed:", error)

    return null
  }
}

/**
 * Deletes objects, best effort.
 *
 * Returns how many were asked for, not how many succeeded: every caller treats a
 * leftover object as recoverable (a missing one is not), so a failure is logged
 * rather than raised. R2 takes a batch in one call, which is why the array is
 * passed through whole.
 */
export async function deleteMediaObjects(keys: string[]): Promise<number> {
  if (keys.length === 0) {
    return 0
  }

  const bucket = await mediaBucket()

  if (!bucket) {
    return 0
  }

  try {
    await bucket.delete(keys)

    return keys.length
  } catch (error) {
    console.error("[media] delete failed:", error)

    return 0
  }
}
