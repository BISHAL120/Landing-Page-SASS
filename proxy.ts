import { NextResponse, type NextRequest } from "next/server"

import {
  SESSION_COOKIE_NAME,
  classifySessionCookie,
} from "@/lib/auth/cookies"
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

/**
 * Session handling for the own-auth core.
 *
 * Next.js's Proxy guide is explicit that proxy is not for data fetching and
 * runs on prefetches and static routes, so this deliberately does not query
 * Neon per request: it only recognises a well-formed session cookie and clears
 * one that could not have been issued by us. Validity (expiry, revocation,
 * pending MFA) is enforced by requireUser / requireApiUser on every server
 * render, action and route handler, which is also where the protected-route
 * redirects live.
 */
function withOwnSession(
  request: NextRequest,
  forwardHeaders: Headers
): NextResponse {
  const value = request.cookies.get(SESSION_COOKIE_NAME)?.value
  const presence = classifySessionCookie(value)
  const response = NextResponse.next({ request: { headers: forwardHeaders } })

  if (presence === "malformed") {
    const options = {
      path: "/",
      httpOnly: true,
      sameSite: "lax" as const,
      secure: process.env.NODE_ENV === "production",
      maxAge: 0,
    }

    response.cookies.set(SESSION_COOKIE_NAME, "", options)
    response.headers.set("Cache-Control", "private, no-store")
  } else if (presence === "present") {
    // Only responses that may carry a session opt out of CDN caching. Setting
    // this unconditionally would drop the cache for public marketing pages and
    // published storefronts.
    response.headers.set("Cache-Control", "private, no-store")
  }

  return response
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

    // The session handling is skipped for storefront hosts on purpose: a shopper
    // has no session, so it would be a wasted round trip on the busiest public
    // path — and a response carrying a session cookie gets `private, no-store`,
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

  return withOwnSession(request, headers)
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
