import { NextResponse, type NextRequest } from "next/server"

import { resolveRequestOrigin } from "@/lib/auth/redirect"
import { requireApiUser } from "@/lib/auth/session"
import { queryOne } from "@/lib/db/query"
import { withTenantTransaction } from "@/lib/db/tenant"
import { getLimit } from "@/lib/entitlements/service"
import { productImageKey } from "@/lib/media/keys"
import { putMediaObject } from "@/lib/media/r2"
import { readBoundedBody } from "@/lib/media/read-body"
import { declaredImageTypeMatches, sniffImageType } from "@/lib/media/sniff"
import { createLogger, newRequestId } from "@/lib/observability/log"
import { hasPermission } from "@/lib/permissions"
import { workspaceStorageBytesFromDb } from "@/lib/stores/repository"
import {
  effectiveImageLimit,
  formatImageSize,
  isAllowedImageType,
} from "@/lib/stores/images"
import { mediaUploadRequestSchema } from "@/lib/stores/schema"
import { getMembership } from "@/lib/tenancy/router"

/**
 * Stores one product image in the media bucket.
 *
 * The bytes arrive straight from the browser, so this is the bucket's only writer
 * and therefore the only place each rule can be enforced: permission, the content
 * type, the plan's per-file ceiling, the workspace's total allowance, and the key
 * itself. The Supabase bucket this replaces carried its own `file_size_limit` as a
 * backstop for a client that lied about a file's size; R2 has no per-object
 * equivalent, which is affordable only because there is no second way in.
 *
 * The workspace and store are query parameters rather than body fields on
 * purpose: they are needed to authorize the request, and having them up front
 * means an oversized body is refused before a byte of it is read.
 *
 * The body is the raw file rather than multipart, so the declared length is the
 * file's own length.
 */

/** Refusals a route handler answers with, as opposed to a redirect. */
const REFUSALS = {
  unauthenticated: {
    status: 401,
    error: "Sign in to upload images.",
  },
  suspended: {
    status: 403,
    error: "This account is suspended.",
  },
  mfa_required: {
    status: 403,
    error: "Finish signing in with your second factor.",
  },
} as const

export async function POST(request: NextRequest) {
  // No session id to correlate with, so the edge's `cf-ray` is the one handle
  // that can be matched against the Worker's logs.
  const log = createLogger({
    component: "media.upload",
    requestId: request.headers.get("cf-ray") ?? newRequestId(),
  })

  // Same-origin only. Two things already make a cross-site request impractical -
  // the session cookie is `SameSite=Lax`, so it is not carried, and no `image/*`
  // type is CORS-simple, so a form post cannot be built without a preflight this
  // route never approves - but the endpoint should not have to rely on both of
  // those staying true. `Origin` is sent on every browser POST; a request without
  // one is a script, and a script has no ambient session to abuse.
  const origin = request.headers.get("origin")
  const requestOrigin = resolveRequestOrigin({
    forwardedHost: request.headers.get("x-forwarded-host"),
    forwardedProto: request.headers.get("x-forwarded-proto"),
    host: request.headers.get("host"),
    fallback: request.nextUrl.origin,
  })

  if (origin && origin !== requestOrigin) {
    return NextResponse.json(
      { error: "That upload request is not valid." },
      { status: 403 }
    )
  }

  const auth = await requireApiUser()

  if (!auth.ok) {
    const refusal = REFUSALS[auth.reason]

    return NextResponse.json(
      { error: refusal.error },
      { status: refusal.status }
    )
  }

  const parsed = mediaUploadRequestSchema.safeParse({
    workspaceId: request.nextUrl.searchParams.get("workspaceId"),
    storeId: request.nextUrl.searchParams.get("storeId"),
  })

  if (!parsed.success) {
    return NextResponse.json(
      { error: "That upload request is not valid." },
      { status: 400 }
    )
  }

  const { workspaceId, storeId } = parsed.data
  const requestLog = log.with({ workspaceId, storeId })

  const membership = await getMembership(workspaceId, auth.user.id)

  if (!membership) {
    return NextResponse.json(
      { error: "You do not have access to this workspace." },
      { status: 403 }
    )
  }

  if (!hasPermission(membership.role, "store.manage")) {
    return NextResponse.json(
      { error: "You do not have permission to upload images here." },
      { status: 403 }
    )
  }

  // The media type is taken from the header sent with the bytes, never from a
  // filename, and it decides the extension the key gets.
  const contentType = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase()

  if (!isAllowedImageType(contentType)) {
    return NextResponse.json(
      { error: "Upload a PNG, JPEG, WebP or AVIF image" },
      { status: 400 }
    )
  }

  const maxBytes = effectiveImageLimit(
    await getLimit(workspaceId, "media.max_file_bytes")
  )

  // The fast path: a declared length over the limit is refused without touching
  // the body at all. It is not the check that holds - the read below is - because
  // the header is the client's claim.
  const declaredLength = Number(request.headers.get("content-length") ?? "")

  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return NextResponse.json(
      { error: `Select an image under ${formatImageSize(maxBytes)}.` },
      { status: 413 }
    )
  }

  const userContext = {
    userId: auth.user.id,
    workspaceId,
    actor: "user" as const,
  }

  // The store must belong to this workspace before a key is minted for it, or a
  // member of one workspace could upload into another one's prefix.
  let store: { id: string } | null = null

  try {
    store = await withTenantTransaction(userContext, (client) =>
      queryOne<{ id: string }>(
        client,
        `select id from public.stores
         where workspace_id = $1 and id = $2
         limit 1`,
        [workspaceId, storeId]
      )
    )
  } catch {
    store = null
  }

  if (!store) {
    return NextResponse.json(
      { error: "That store no longer exists." },
      { status: 404 }
    )
  }

  // The plan's total allowance, checked against what the workspace already holds.
  // This is a fail-fast courtesy: the authoritative check is inside
  // `saveProduct`, which measures the stored objects before recording them.
  const storageLimit = await getLimit(workspaceId, "storage.bytes")

  if (storageLimit !== null) {
    let used: number | null = null
    let usageError: unknown = null

    try {
      used = await withTenantTransaction(userContext, (client) =>
        workspaceStorageBytesFromDb(client, workspaceId)
      )
    } catch (error) {
      usageError = error
      used = null
    }

    // Fail closed: a quota that cannot be measured is not a quota.
    if (usageError !== null || used === null || typeof used !== "number") {
      requestLog.failure("could not read storage usage", usageError ?? "unknown")

      return NextResponse.json(
        { error: "Could not check your storage usage. Try again." },
        { status: 500 }
      )
    }

    if (
      Number.isFinite(declaredLength) &&
      declaredLength > 0 &&
      used + declaredLength > storageLimit
    ) {
      return NextResponse.json(
        {
          error: `This workspace has used ${formatImageSize(used)} of its ${formatImageSize(storageLimit)} storage. Remove some images or upgrade to upload more.`,
        },
        { status: 400 }
      )
    }
  }

  // Read the body with a ceiling rather than buffering it and asking afterwards:
  // a client that declares a small `Content-Length`, or sends a chunked body with
  // none at all, would otherwise be buffered into the isolate's memory first.
  const body = await readBoundedBody(request.body, maxBytes)

  if (!body.ok) {
    if (body.reason === "unreadable") {
      return NextResponse.json(
        { error: "Could not read the upload. Try again." },
        { status: 500 }
      )
    }

    if (body.reason === "too_large") {
      return NextResponse.json(
        { error: `Select an image under ${formatImageSize(maxBytes)}.` },
        { status: 413 }
      )
    }

    return NextResponse.json({ error: "That file is empty" }, { status: 400 })
  }

  const bytes = body.bytes

  // What the file is, as opposed to what the request said it was. A mismatch is
  // refused rather than corrected: the client's own type is what the form
  // displayed and what the merchant chose, so silently storing something else
  // would be a surprise.
  const sniffed = sniffImageType(bytes)

  if (!sniffed) {
    return NextResponse.json(
      { error: "That file is not a PNG, JPEG, WebP or AVIF image." },
      { status: 400 }
    )
  }

  if (!declaredImageTypeMatches(contentType, bytes)) {
    return NextResponse.json(
      { error: "That file is not the image type it says it is." },
      { status: 400 }
    )
  }

  const key = productImageKey(workspaceId, storeId, contentType)

  if (!key) {
    return NextResponse.json(
      { error: "Upload a PNG, JPEG, WebP or AVIF image" },
      { status: 400 }
    )
  }

  const put = await putMediaObject(key, bytes, {
    contentType,
    customMetadata: { workspaceId, storeId },
  })

  if (!put.ok) {
    if (put.reason === "unavailable") {
      requestLog.error("the media bucket binding is not configured")

      return NextResponse.json(
        { error: "Image storage is not configured." },
        { status: 503 }
      )
    }

    return NextResponse.json(
      { error: "Could not store the image. Try again." },
      { status: 500 }
    )
  }

  requestLog.info("image stored", { bytes: bytes.byteLength, contentType })

  // Only the key comes back: the public URL is derived from configuration, so
  // storing one would freeze today's host into the database.
  return NextResponse.json({ storagePath: key })
}
