import { NextResponse, type NextRequest } from "next/server"

import { updateSession } from "@/lib/supabase/proxy"
import {
  STOREFRONT_HOST_HEADER,
  isStorefrontHost,
  normalizeHost,
} from "@/lib/storefront/host"

/**
 * Paths that must stay reachable on a storefront host.
 *
 * Rewriting them sent `/robots.txt` to a route that answers with a 404 for
 * anything but the site root, and would have made a `.well-known` domain
 * verification challenge impossible to serve.
 */
function isMetadataPath(pathname: string): boolean {
  return (
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    pathname.startsWith("/.well-known/")
  )
}

/**
 * API routes are reached on the merchant's own hostname and must not be
 * rewritten onto the storefront page route.
 *
 * The checkout posts to a relative `/api/v1/public/orders` so it stays
 * same-origin and needs no CORS. Rewriting that to `/storefront/api/...` sent it
 * to the storefront route, which answers with a 404 for any path but its root.
 *
 * The routes themselves are host-agnostic: they read the request's Host header
 * to work out which storefront they are serving, which is the same value they
 * would have seen after a rewrite.
 */
function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/")
}

// Next.js 16 renamed the `middleware` file convention to `proxy`.
// Note: `export const runtime` is not permitted here and will throw.
export async function proxy(request: NextRequest) {
  const host = normalizeHost(request.headers.get("host") ?? "")

  if (
    isStorefrontHost(host) &&
    !isMetadataPath(request.nextUrl.pathname) &&
    !isApiPath(request.nextUrl.pathname)
  ) {
    // A merchant's storefront owns its whole hostname, so every path is
    // rewritten onto the storefront route while the visitor keeps seeing the
    // subdomain or custom domain in their address bar.
    const url = request.nextUrl.clone()
    url.pathname = `/storefront${request.nextUrl.pathname}`

    // Forwarded explicitly rather than read from `host` downstream. After a
    // rewrite the header still holds the original value, but relying on that
    // would make the storefront's behaviour depend on a Next.js implementation
    // detail; this makes it a stated contract between the two files.
    const headers = new Headers(request.headers)
    headers.set(STOREFRONT_HOST_HEADER, host)

    const response = NextResponse.rewrite(url, { request: { headers } })

    // The session refresh is skipped for storefront hosts on purpose: a shopper
    // has no session, so it would be a wasted round trip on the busiest public
    // path — and a response carrying an `sb-*` cookie gets `private, no-store`,
    // which would defeat edge caching for the published page.
    response.headers.set(
      "Cache-Control",
      "public, s-maxage=60, stale-while-revalidate=300"
    )

    return response
  }

  // `/storefront` is a real route, so a request to the app's own host could
  // otherwise carry a client-supplied `x-storefront-host` and render another
  // tenant's store under the platform origin. Clearing it here means the route
  // can trust the header, and only the branch above ever sets it.
  const headers = new Headers(request.headers)
  headers.delete(STOREFRONT_HOST_HEADER)

  return await updateSession(request, headers)
}

export const config = {
  matcher: [
    /*
     * Run on everything except:
     * - _next/static (build assets)
     * - _next/image (image optimisation)
     * - favicon.ico
     * - static image files
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
}
