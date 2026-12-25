import { getCloudflareContext } from "@opennextjs/cloudflare"

/**
 * The media bucket.
 *
 * Two ways in, chosen by configuration:
 *
 * - R2 S3 credentials (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
 *   `R2_SECRET_ACCESS_KEY`) for the VPS/Node deployment, where Cloudflare
 *   bindings do not exist. Requests are signed with SigV4 and go to the
 *   account's R2 S3 endpoint.
 * - The `MEDIA_BUCKET` binding in the Cloudflare Worker runtime (`wrangler dev`,
 *   the OpenNext Worker build). On a VPS with no S3 credentials there is no
 *   bucket at all, and callers report "not configured" rather than throwing.
 *
 * Typed here rather than with `@cloudflare/workers-types`, which the app does
 * not depend on: this is the whole of the R2 API the app uses.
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

type R2S3Config = {
  accountId: string
  accessKeyId: string
  secretAccessKey: string
  bucket: string
}

const DEFAULT_BUCKET = "bikry-media"
const S3_REGION = "auto"
const S3_SERVICE = "s3"
const S3_TIMEOUT_MS = 20_000
const EMPTY_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

function r2S3Config(): R2S3Config | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim()
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim()
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim()

  if (!accountId || !accessKeyId || !secretAccessKey) {
    return null
  }

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket: process.env.R2_BUCKET_NAME?.trim() || DEFAULT_BUCKET,
  }
}

async function mediaBinding(): Promise<MediaBucket | null> {
  // Only ask OpenNext for a context when one exists. In a plain Node process
  // without the Worker context the async lookup would try to start Wrangler,
  // which is neither installed nor wanted on the VPS.
  if (!(Symbol.for("__cloudflare-context__") in globalThis)) {
    return null
  }

  try {
    const { env } = await getCloudflareContext({ async: true })

    return (env as { MEDIA_BUCKET?: MediaBucket }).MEDIA_BUCKET ?? null
  } catch {
    return null
  }
}

type MediaBackend =
  | { kind: "s3"; config: R2S3Config }
  | { kind: "binding"; bucket: MediaBucket }

async function mediaBackend(): Promise<MediaBackend | null> {
  const config = r2S3Config()

  if (config) {
    return { kind: "s3", config }
  }

  const bucket = await mediaBinding()

  return bucket ? { kind: "binding", bucket } : null
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return copy
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ""

  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0")
  }

  return out
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data

  return bytesToHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes)))
  )
}

async function hmacSha256(
  key: Uint8Array | string,
  data: string
): Promise<Uint8Array> {
  const rawKey =
    typeof key === "string" ? new TextEncoder().encode(key) : key

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(rawKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )

  return new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      cryptoKey,
      toArrayBuffer(new TextEncoder().encode(data))
    )
  )
}

/**
 * One SigV4-signed request against the account's R2 S3 endpoint.
 *
 * The payload hash, date and host are all signed; content type and cache
 * control are signed too because they are sent. Nothing here ever logs the
 * access key, secret or a signed header.
 */
async function s3Request(
  config: R2S3Config,
  method: "GET" | "HEAD" | "PUT" | "DELETE",
  key: string,
  options: {
    body?: Uint8Array
    contentType?: string
    cacheControl?: string
  } = {}
): Promise<Response> {
  const now = new Date()
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "")
  const dateStamp = amzDate.slice(0, 8)
  const host = `${config.accountId}.r2.cloudflarestorage.com`
  const canonicalUri = `/${config.bucket}/${key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`
  const payloadHash = options.body ? await sha256Hex(options.body) : EMPTY_SHA256

  const headers: Record<string, string> = {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  }

  if (options.contentType) {
    headers["content-type"] = options.contentType
  }

  if (options.cacheControl) {
    headers["cache-control"] = options.cacheControl
  }

  const signedHeaderNames = ["host", ...Object.keys(headers)]
    .map((name) => name.toLowerCase())
    .sort()

  const canonicalHeaders = `${signedHeaderNames
    .map((name) =>
      name === "host" ? `host:${host}` : `${name}:${headers[name]!.trim()}`
    )
    .join("\n")}\n`
  const signedHeaders = signedHeaderNames.join(";")
  const canonicalRequest = `${method}\n${canonicalUri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`
  const scope = `${dateStamp}/${S3_REGION}/${S3_SERVICE}/aws4_request`
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${await sha256Hex(canonicalRequest)}`

  const kDate = await hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp)
  const kRegion = await hmacSha256(kDate, S3_REGION)
  const kService = await hmacSha256(kRegion, S3_SERVICE)
  const kSigning = await hmacSha256(kService, "aws4_request")
  const signature = bytesToHex(await hmacSha256(kSigning, stringToSign))

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`

  const init: RequestInit = {
    method,
    headers: { ...headers, authorization },
    signal: AbortSignal.timeout(S3_TIMEOUT_MS),
  }

  if (options.body) {
    init.body = toArrayBuffer(options.body)
  }

  return fetch(`https://${host}${canonicalUri}`, init)
}

function headerNumber(response: Response, name: string): number {
  const parsed = Number(response.headers.get(name) ?? "")
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

function headerEtag(response: Response): string {
  return (response.headers.get("etag") ?? "").replace(/^"|"$/g, "")
}

/** Whether the app can reach the media bucket at all. */
export async function mediaStorageConfigured(): Promise<boolean> {
  return (await mediaBackend()) !== null
}

export type PutMediaResult =
  | { ok: true }
  /** No binding or S3 credentials: a configuration fault, not a failed upload. */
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
  const backend = await mediaBackend()

  if (!backend) {
    return { ok: false, reason: "unavailable" }
  }

  if (backend.kind === "s3") {
    try {
      const response = await s3Request(backend.config, "PUT", key, {
        body: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
        contentType: options.contentType,
        cacheControl: "public, max-age=31536000, immutable",
      })

      if (!response.ok) {
        console.error(`[media] R2 put failed: HTTP ${response.status}`)
        return { ok: false, reason: "failed" }
      }

      return { ok: true }
    } catch (error) {
      console.error(
        `[media] R2 put failed: ${error instanceof Error ? error.message : String(error)}`
      )
      return { ok: false, reason: "failed" }
    }
  }

  try {
    await backend.bucket.put(key, bytes, {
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
 * written. Null covers both "no such object" and "no bucket" - both mean the
 * save cannot be verified, which is a refusal either way.
 */
export async function headMediaObject(
  key: string
): Promise<MediaObjectHead | null> {
  const backend = await mediaBackend()

  if (!backend) {
    return null
  }

  if (backend.kind === "s3") {
    try {
      const response = await s3Request(backend.config, "HEAD", key)

      if (response.status === 404 || !response.ok) {
        return null
      }

      return {
        size: headerNumber(response, "content-length"),
        contentType: response.headers.get("content-type"),
        etag: headerEtag(response),
      }
    } catch (error) {
      console.error(
        `[media] R2 head failed: ${error instanceof Error ? error.message : String(error)}`
      )
      return null
    }
  }

  try {
    const object = await backend.bucket.head(key)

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
  const backend = await mediaBackend()

  if (!backend) {
    return null
  }

  if (backend.kind === "s3") {
    try {
      const response = await s3Request(backend.config, "GET", key)

      if (response.status === 404 || !response.ok || !response.body) {
        return null
      }

      return {
        size: headerNumber(response, "content-length"),
        contentType: response.headers.get("content-type"),
        etag: headerEtag(response),
        body: response.body,
      }
    } catch (error) {
      console.error(
        `[media] R2 get failed: ${error instanceof Error ? error.message : String(error)}`
      )
      return null
    }
  }

  try {
    const object = await backend.bucket.get(key)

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
 * Returns how many were asked for (binding) or deleted (S3), not how many
 * failed: every caller treats a leftover object as recoverable (a missing one
 * is not), so a failure is logged rather than raised.
 */
export async function deleteMediaObjects(keys: string[]): Promise<number> {
  if (keys.length === 0) {
    return 0
  }

  const backend = await mediaBackend()

  if (!backend) {
    return 0
  }

  if (backend.kind === "s3") {
    let deleted = 0

    await Promise.all(
      keys.map(async (key) => {
        try {
          const response = await s3Request(backend.config, "DELETE", key)

          if (response.ok || response.status === 404) {
            deleted += 1
          } else {
            console.error(`[media] R2 delete failed: HTTP ${response.status}`)
          }
        } catch (error) {
          console.error(
            `[media] R2 delete failed: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      })
    )

    return deleted
  }

  try {
    await backend.bucket.delete(keys)

    return keys.length
  } catch (error) {
    console.error("[media] delete failed:", error)

    return 0
  }
}
