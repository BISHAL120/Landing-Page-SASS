import { headers } from "next/headers"

import { STOREFRONT_HOST_HEADER, normalizeHost } from "./host"

/**
 * The hostname a storefront request is being served on.
 *
 * Reads the header `proxy.ts` sets, falling back to `Host` so the routes still
 * work when they are reached directly rather than through the rewrite.
 *
 * In its own module rather than `host.ts` because it reaches for `next/headers`,
 * and `host.ts` is imported by client components for `storefrontUrl`. Keeping the
 * request-scoped read separate means importing the URL helpers cannot
 * accidentally pull a server-only API into a client bundle.
 */
export async function currentStorefrontHost(): Promise<string> {
  const requestHeaders = await headers()

  return normalizeHost(
    requestHeaders.get(STOREFRONT_HOST_HEADER) ??
      requestHeaders.get("host") ??
      ""
  )
}
