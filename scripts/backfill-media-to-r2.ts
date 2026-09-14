/**
 * Copies every object `product_images` references out of Supabase Storage and
 * into the media R2 bucket.
 *
 * A one-off cutover tool for the move to R2, kept in the repository because it is
 * the record of how the existing media got there. It is idempotent: an object is
 * re-uploaded and `byte_size` re-set on every run, so re-running it after a
 * partial failure is the recovery, and running it twice changes nothing.
 *
 * It needs the bucket to exist and the migration that adds `product_images.
 * byte_size` to have been applied. It does *not* need R2 API credentials: objects
 * go up through the Wrangler CLI, so an interactive `wrangler login` is the only
 * authority involved (and no long-lived token has to be created for a one-off).
 *
 *   pnpm wrangler login
 *   pnpm media:backfill
 *
 * Object keys are preserved exactly, so no row has to be rewritten - the
 * storefront URL builder is the only thing that changes about them.
 */
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const BUCKET = process.env.MEDIA_BUCKET_NAME ?? "bikry-media"
const CACHE_CONTROL = "public, max-age=31536000, immutable"

const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  avif: "image/avif",
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()

  if (!value) {
    throw new Error(`${name} is not set. Run this with --env-file=.env.`)
  }

  return value
}

function contentTypeFor(key: string): string {
  const extension = key.split(".").pop()?.toLowerCase() ?? ""
  const contentType = CONTENT_TYPE_BY_EXTENSION[extension]

  if (!contentType) {
    throw new Error(
      `No content type is known for "${key}". Add its extension to CONTENT_TYPE_BY_EXTENSION.`
    )
  }

  return contentType
}

/** Runs the Wrangler CLI against the remote bucket, quietly, and returns stdout. */
function wrangler(args: string[]): Buffer {
  return execFileSync(
    "pnpm",
    ["exec", "wrangler", ...args, "--remote"],
    // A 1.5 MB object read back for verification needs more than the 1 MB
    // default, and a failure has to be an exception rather than a truncated read.
    { maxBuffer: 64 * 1024 * 1024 }
  )
}

/**
 * Content digest of one object.
 *
 * The verification compares hashes rather than lengths: a truncated upload is the
 * failure a length check catches, and a corrupted one of the same size is the
 * failure it does not - and a corrupted image is worse, because it looks stored.
 */
function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex")
}

type ImageRow = { storage_path: string; byte_size: number | null }

async function main(): Promise<void> {
  const url = requireEnv("NEXT_PUBLIC_SUPABASE_URL")
  const serviceKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY")

  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  }

  const rowsResponse = await fetch(
    `${url}/rest/v1/product_images?select=storage_path,byte_size`,
    { headers }
  )

  if (!rowsResponse.ok) {
    throw new Error(
      `Could not read product_images: ${rowsResponse.status} ${await rowsResponse.text()}`
    )
  }

  const rows = (await rowsResponse.json()) as ImageRow[]

  console.log(`${rows.length} object(s) referenced by product_images.`)

  if (rows.length === 0) {
    console.log("Nothing to copy.")
    return
  }

  const workDir = mkdtempSync(join(tmpdir(), "media-backfill-"))
  let copied = 0

  try {
    for (const row of rows) {
      const key = row.storage_path
      const file = join(workDir, key.replaceAll("/", "__"))

      const download = await fetch(
        `${url}/storage/v1/object/public/product-images/${key}`
      )

      if (!download.ok) {
        throw new Error(
          `Could not download ${key}: ${download.status} ${download.statusText}`
        )
      }

      const bytes = Buffer.from(await download.arrayBuffer())
      writeFileSync(file, bytes)

      wrangler([
        "r2",
        "object",
        "put",
        `${BUCKET}/${key}`,
        "--file",
        file,
        "--content-type",
        contentTypeFor(key),
        "--cache-control",
        CACHE_CONTROL,
      ])

      // Read back rather than trust the put's exit code: the row's recorded size
      // is what the plan's quota is enforced against, and an object that arrived
      // damaged would leave the storefront serving a broken image with a size that
      // says it is fine.
      const stored = wrangler(["r2", "object", "get", `${BUCKET}/${key}`, "--pipe"])
      const expected = digest(bytes)

      if (digest(stored) !== expected) {
        throw new Error(
          `${key}: the stored object does not match the source (${stored.byteLength} bytes read back of ${bytes.byteLength}).`
        )
      }

      const patch = await fetch(
        `${url}/rest/v1/product_images?storage_path=eq.${encodeURIComponent(key)}`,
        {
          method: "PATCH",
          headers: { ...headers, Prefer: "return=minimal" },
          body: JSON.stringify({ byte_size: bytes.byteLength }),
        }
      )

      if (!patch.ok) {
        throw new Error(
          `Could not record the size of ${key}: ${patch.status} ${await patch.text()}`
        )
      }

      copied += 1
      console.log(`  ${key}  ${bytes.byteLength} bytes`)
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }

  console.log(`\n${copied}/${rows.length} object(s) in ${BUCKET}, sizes recorded.`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
