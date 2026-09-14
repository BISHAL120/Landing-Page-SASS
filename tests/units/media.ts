/**
 * The media layer's pure rules: how a key is minted, what a key may look like,
 * and where a stored object is served from.
 *
 * The bucket itself is exercised where a bucket exists - `cf:preview` locally,
 * and the isolation suite for the database half. These are the checks that need
 * no credentials and no runtime, and they are the ones a refactor breaks quietly:
 * a key that stops matching its own pattern would be accepted by the upload
 * endpoint and then rejected by `save_product`, which reads as "the save silently
 * dropped the image".
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import {
  APP_MEDIA_PATH,
  isMediaKey,
  mediaBaseUrl,
  mediaObjectUrl,
  productImageKey,
} from "../../lib/media/keys.ts"
import {
  MAX_PRODUCT_IMAGE_BYTES,
  formatImageSize,
} from "../../lib/stores/images.ts"
import { sniffImageType } from "../../lib/media/sniff.ts"
import { readBoundedBody } from "../../lib/media/read-body.ts"
import {
  mediaUploadRequestSchema,
  productImageSchema,
} from "../../lib/stores/schema.ts"

const { check, finish } = createChecker()

const WORKSPACE = "11111111-2222-4333-8444-555555555555"
const STORE = "99999999-8888-4777-8666-555555555555"

/** The environment variable the URL builder reads, kept in one place. */
const MEDIA_BASE_URL_ENV = "NEXT_PUBLIC_MEDIA_BASE_URL"

function withMediaBaseUrl<T>(value: string | undefined, run: () => T): T {
  const previous = process.env[MEDIA_BASE_URL_ENV]

  if (value === undefined) {
    delete process.env[MEDIA_BASE_URL_ENV]
  } else {
    process.env[MEDIA_BASE_URL_ENV] = value
  }

  try {
    return run()
  } finally {
    if (previous === undefined) {
      delete process.env[MEDIA_BASE_URL_ENV]
    } else {
      process.env[MEDIA_BASE_URL_ENV] = previous
    }
  }
}

async function main() {
  // --- Minting -------------------------------------------------------------

  const key = productImageKey(WORKSPACE, STORE, "image/webp")

  check(
    "a minted key carries the tenant, the store and its own name",
    key === `${WORKSPACE}/${STORE}/${key?.split("/")[2]}` && isMediaKey(key ?? ""),
    key
  )

  // The extension comes from the validated content type and never from a
  // filename, so a file called `payload.html` cannot decide what is stored.
  const extensions: Record<string, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/avif": ".avif",
  }

  for (const [contentType, extension] of Object.entries(extensions)) {
    const minted = productImageKey(WORKSPACE, STORE, contentType)

    check(
      `${contentType} gets a ${extension} key`,
      Boolean(minted) && minted!.endsWith(extension) && isMediaKey(minted!),
      minted
    )
  }

  check(
    "a type the platform does not accept has no key",
    productImageKey(WORKSPACE, STORE, "image/svg+xml") === null &&
      productImageKey(WORKSPACE, STORE, "text/html") === null,
    productImageKey(WORKSPACE, STORE, "image/svg+xml")
  )

  // Two uploads of the same file must not be able to overwrite each other, and
  // an object must never be rewritten at a key the edge has cached for a year.
  const first = productImageKey(WORKSPACE, STORE, "image/png")
  const second = productImageKey(WORKSPACE, STORE, "image/png")

  check("two keys for the same input differ", first !== second, [first, second])

  // --- Shape ---------------------------------------------------------------

  check(
    "a key with a traversal is refused",
    !isMediaKey(`${WORKSPACE}/${STORE}/../../../etc/passwd`) &&
      !isMediaKey(`${WORKSPACE}/../${STORE}/x.png`)
  )

  check(
    "a key with a scheme or a leading slash is refused",
    !isMediaKey(`https://media.bikry.store/${WORKSPACE}/${STORE}/x.png`) &&
      !isMediaKey(`/${WORKSPACE}/${STORE}/x.png`)
  )

  check(
    "a key from outside a workspace is refused",
    !isMediaKey(`not-a-uuid/${STORE}/x.png`) &&
      !isMediaKey(`${WORKSPACE}/x.png`) &&
      !isMediaKey(`${WORKSPACE}/${STORE}/`) &&
      !isMediaKey("")
  )

  // The rule the upload endpoint mints by and the rule the save enforces have to
  // be the same rule, or an image uploads and then cannot be attached.
  const parsed = productImageSchema.safeParse({
    storagePath: key,
    altText: "",
  })

  check(
    "the save accepts a key the endpoint mints",
    parsed.success,
    parsed.success ? key : parsed.error.issues
  )

  check(
    "the save refuses a key the endpoint would never mint",
    !productImageSchema.safeParse({
      storagePath: `https://media.bikry.store/${WORKSPACE}/${STORE}/x.png`,
      altText: "",
    }).success
  )

  // --- Where an object is served from --------------------------------------

  check(
    "a configured media host is used as it is",
    withMediaBaseUrl("https://media.bikry.store", () => mediaObjectUrl(key!)) ===
      `https://media.bikry.store/${key}`,
    mediaObjectUrl(key!)
  )

  // A trailing slash in the configuration would otherwise produce `//` in every
  // image URL, which some caches treat as a different resource.
  check(
    "a trailing slash on the media host is trimmed",
    withMediaBaseUrl("https://media.bikry.store///", () => mediaObjectUrl(key!)) ===
      `https://media.bikry.store/${key}`
  )

  check(
    "an unset media host falls back to the app's own route",
    withMediaBaseUrl(undefined, () => mediaObjectUrl(key!)) ===
      `${APP_MEDIA_PATH}/${key}`,
    withMediaBaseUrl(undefined, () => mediaObjectUrl(key!))
  )

  check(
    "a blank media host falls back rather than producing a bare path",
    withMediaBaseUrl("", () => mediaBaseUrl()) === APP_MEDIA_PATH &&
      withMediaBaseUrl("   ", () => mediaBaseUrl()) === APP_MEDIA_PATH
  )

  // The message a merchant reads has to quote the limit that actually applies.
  check(
    "the platform ceiling is quoted as 1.5 MB",
    formatImageSize(MAX_PRODUCT_IMAGE_BYTES) === "1.5 MB",
    formatImageSize(MAX_PRODUCT_IMAGE_BYTES)
  )

  // --- What the bytes are ---------------------------------------------------
  //
  // The declared content type is a claim; these are the checks that decide what
  // the endpoint will store and what the save will later accept.

  const utf8 = (value: string) => new TextEncoder().encode(value)
  const concat = (...parts: Uint8Array[]) => {
    const total = parts.reduce((sum, part) => sum + part.length, 0)
    const joined = new Uint8Array(total)
    let offset = 0

    for (const part of parts) {
      joined.set(part, offset)
      offset += part.length
    }

    return joined
  }

  const samples: Record<string, { bytes: Uint8Array; type: string | null }> = {
    png: {
      bytes: concat(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        utf8("rest of the file")
      ),
      type: "image/png",
    },
    jpeg: {
      bytes: concat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), utf8("...")),
      type: "image/jpeg",
    },
    webp: {
      bytes: concat(utf8("RIFF"), new Uint8Array([0, 0, 0, 0]), utf8("WEBP")),
      type: "image/webp",
    },
    avif: {
      bytes: concat(
        new Uint8Array([0, 0, 0, 0x20]),
        utf8("ftypavif"),
        utf8("...")
      ),
      type: "image/avif",
    },
    // The two that have to be refused: an HTML document and an SVG, both of which
    // have been served as `image/png` by somebody who renamed a file.
    html: { bytes: utf8("<html><body>not an image</body></html>"), type: null },
    svg: { bytes: utf8('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), type: null },
    // A signature that stops short is not a signature.
    truncated: { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), type: null },
    empty: { bytes: new Uint8Array(), type: null },
  }

  for (const [name, sample] of Object.entries(samples)) {
    check(
      `${name} is detected as ${sample.type ?? "not an image"}`,
      sniffImageType(sample.bytes) === sample.type,
      sniffImageType(sample.bytes)
    )
  }

  // Every type the sniffer can return has to be one a key can be minted for, or
  // the endpoint would accept a file it cannot name.
  for (const type of ["image/png", "image/jpeg", "image/webp", "image/avif"]) {
    check(
      `${type} is both sniffable and storable`,
      Object.values(samples).some((sample) => sample.type === type) &&
        Boolean(productImageKey(WORKSPACE, STORE, type))
    )
  }

  // --- Normalised ids -------------------------------------------------------

  const upperCased = mediaUploadRequestSchema.safeParse({
    workspaceId: WORKSPACE.toUpperCase(),
    storeId: STORE.toUpperCase(),
  })

  check(
    "an upper-cased workspace id is normalised rather than rejected",
    upperCased.success &&
      upperCased.data.workspaceId === WORKSPACE &&
      upperCased.data.storeId === STORE,
    upperCased.success ? upperCased.data : upperCased.error.issues
  )

  check(
    "an id that is not a uuid is still rejected",
    !mediaUploadRequestSchema.safeParse({
      workspaceId: "not-a-uuid",
      storeId: STORE,
    }).success
  )

  // --- The body ceiling -----------------------------------------------------
  //
  // The route's memory ceiling is the one thing that cannot be exercised through
  // the running app (a browser sets `Content-Length` on a file, so the header
  // check answers first), and it is exactly the path a lying client takes.

  const streamOf = (chunks: Uint8Array[]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk)
        }
        controller.close()
      },
    })

  const LIMIT = 1024
  const chunk = (length: number, fill = 1) => new Uint8Array(length).fill(fill)

  const readable = await readBoundedBody(streamOf([chunk(600), chunk(424)]), LIMIT)

  check(
    "a body at the limit is read whole",
    readable.ok && readable.bytes.byteLength === LIMIT,
    readable.ok ? readable.bytes.byteLength : readable.reason
  )

  check(
    "the bytes survive being joined",
    readable.ok &&
      readable.bytes[0] === 1 &&
      readable.bytes[LIMIT - 1] === 1,
    readable.ok ? readable.bytes.byteLength : readable.reason
  )

  const overInOne = await readBoundedBody(streamOf([chunk(LIMIT + 1)]), LIMIT)

  check(
    "a body one byte over the limit is refused",
    !overInOne.ok && overInOne.reason === "too_large",
    overInOne.ok ? overInOne.bytes.byteLength : overInOne.reason
  )

  // Across chunks, which is what a chunked upload looks like: the ceiling has to
  // hold against a running total, not against any single chunk.
  const overInMany = await readBoundedBody(
    streamOf([chunk(600), chunk(600), chunk(600)]),
    LIMIT
  )

  check(
    "a body that passes the limit while streaming is refused",
    !overInMany.ok && overInMany.reason === "too_large",
    overInMany.ok ? overInMany.bytes.byteLength : overInMany.reason
  )

  check(
    "an empty body is not a file",
    !(await readBoundedBody(streamOf([]), LIMIT)).ok &&
      !(await readBoundedBody(null, LIMIT)).ok
  )

  const failing = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(chunk(10))
      controller.error(new Error("connection dropped"))
    },
  })

  const broken = await readBoundedBody(failing, LIMIT)

  check(
    "a body that dies mid-flight is reported as unreadable",
    !broken.ok && broken.reason === "unreadable",
    broken.ok ? broken.bytes.byteLength : broken.reason
  )

  finish("media")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
