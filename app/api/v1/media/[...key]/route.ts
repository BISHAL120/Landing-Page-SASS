import { NextResponse, type NextRequest } from "next/server"

import { isMediaKey } from "@/lib/media/keys"
import { getMediaObject } from "@/lib/media/r2"

/**
 * Serves a stored object from the media bucket.
 *
 * The fallback, not the production path: in a deployment the media host
 * (`NEXT_PUBLIC_MEDIA_BASE_URL`, an R2 custom domain) serves these bytes from the
 * edge cache without invoking this Worker at all. This route exists so the same
 * URL builder works in local development, on a preview deployment, and anywhere
 * the media host has not been connected yet.
 *
 * Unauthenticated and public, deliberately. The bucket is public-read - anonymous
 * shoppers fetch these images from the custom domain - so requiring a session
 * here would not hide anything, it would only make the fallback disagree with the
 * real path. The dashboard's image picker renders the same URLs, which is why a
 * draft product's image is fetchable before it is published: what is public is
 * the object, and what is private is the page that references it.
 *
 * Nothing is cached in the Worker's Cache API: the response is immutable and the
 * production path is the edge cache, so a local cache would only add a layer that
 * the real deployment does not have.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ key: string[] }> }
) {
  const { key: segments } = await context.params
  const key = segments.join("/")

  // The same anchored pattern the writer mints keys with: a traversal, a scheme
  // or a foreign shape never reaches the bucket.
  if (!isMediaKey(key)) {
    return new NextResponse("Not found", { status: 404 })
  }

  const object = await getMediaObject(key)

  if (!object) {
    return new NextResponse("Not found", { status: 404 })
  }

  // Every key carries a uuid, so an object is never rewritten: a client holding
  // yesterday's ETag cannot be made stale by a new upload.
  if (request.headers.get("if-none-match") === object.etag) {
    return new NextResponse(null, { status: 304 })
  }

  return new NextResponse(object.body, {
    status: 200,
    headers: {
      "Content-Type": object.contentType ?? "application/octet-stream",
      "Content-Length": String(object.size),
      ETag: object.etag,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  })
}
