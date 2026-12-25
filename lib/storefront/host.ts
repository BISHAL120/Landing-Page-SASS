import { PLATFORM_DOMAIN } from "@/lib/stores/schema"

/**
 * Which hostnames belong to the application, and which to a merchant's store.
 *
 * The rule is deliberately "anything that is not ours is a storefront", rather
 * than "anything ending in the platform domain". Custom domains are coming, and
 * a merchant pointing their own domain at the platform must resolve without
 * this file being changed.
 */

/**
 * Header the storefront route reads to learn which hostname it is serving.
 *
 * Shared so proxy.ts (which sets it), the route (which reads it) and the app
 * branch (which clears any client-supplied value) cannot drift apart.
 */
export const STOREFRONT_HOST_HEADER = "x-storefront-host"

/** Hostnames that serve the dashboard, marketing site and API. */
function appHostnames(): string[] {
  const hosts = new Set([
    "localhost",
    "127.0.0.1",
    "::1",
    PLATFORM_DOMAIN,
    `www.${PLATFORM_DOMAIN}`,
    `app.${PLATFORM_DOMAIN}`,
  ])

  // The origin the app is configured to live at, which is what local
  // development and preview deployments use.
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL

  if (siteUrl) {
    try {
      hosts.add(new URL(siteUrl).hostname.toLowerCase())
    } catch {
      // A malformed value is not worth failing a request over; the defaults
      // above still cover the common cases.
    }
  }

  return [...hosts]
}

/** Lowercases a host and drops the port. */
export function normalizeHost(host: string): string {
  const trimmed = host.trim().toLowerCase()

  // A bracketed IPv6 literal keeps its brackets around the address and puts the
  // port after them, so splitting on ":" first turned "[::1]:3000" into "[".
  // That is not an app hostname, which made every request to the loopback
  // address get rewritten as a storefront.
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]")

    return end === -1 ? trimmed : trimmed.slice(1, end)
  }

  return trimmed.split(":")[0] ?? ""
}

/**
 * The platform's own deployment hostnames.
 *
 * A Worker served on `*.workers.dev` is this app, not a merchant's storefront,
 * and it is not in `appHostnames()` because the subdomain is assigned per
 * account and changes per preview deployment.
 *
 * Without this a fresh deploy answers every request as a storefront - including
 * its own root - so the site 404s on the hostname the deploy just printed. It
 * never showed locally because `localhost` is an app host.
 */
function isDeploymentHost(host: string): boolean {
  return host === "workers.dev" || host.endsWith(".workers.dev")
}

export function isAppHost(host: string): boolean {
  const normalized = normalizeHost(host)

  return appHostnames().includes(normalized) || isDeploymentHost(normalized)
}

/** True when the request should be served by the storefront rather than the app. */
export function isStorefrontHost(host: string): boolean {
  const normalized = normalizeHost(host)

  // An empty host means something upstream did not send one. Treating that as a
  // storefront would rewrite every request, so it is treated as the app.
  if (!normalized) {
    return false
  }

  return !isAppHost(normalized)
}

/**
 * Maps a local development host onto the platform hostname the database stores.
 *
 * `alpha-mart.localhost` is how a store is visited during development, but the
 * domain registry holds `alpha-mart.bikry.store` — the subdomain a real
 * visitor uses. Without this translation a local storefront would resolve to
 * nothing, and seeding `.localhost` rows into the registry to work around that
 * would put development data in the production schema.
 */
export function devHostToRegistryHost(host: string): string {
  const normalized = normalizeHost(host)

  // Only in development. Honouring ".localhost" in production would let a
  // request for `acme.localhost` resolve the `acme.bikry.store` store — an
  // alternate hostname nobody configured, and one that would quietly defeat any
  // host allowlist added later.
  if (process.env.NODE_ENV === "production") {
    return normalized
  }

  if (normalized === "localhost" || !normalized.endsWith(".localhost")) {
    return normalized
  }

  const label = normalized.slice(0, -".localhost".length)

  return `${label}.${PLATFORM_DOMAIN}`
}

/** The hostname to look up in the domain registry. */
export function registryHostnameFor(host: string): string {
  return devHostToRegistryHost(host)
}

/**
 * The port this app is served on, when it is not the scheme's default.
 *
 * A storefront link in local development has to carry the dev server's port.
 * `alpha-mart.localhost` resolves, but nothing listens on port 80, so a link
 * without `:3000` is a dead end that looks like a broken route rather than a
 * missing port.
 */
function sitePort(): string {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL

  if (!siteUrl) {
    return ""
  }

  try {
    const { port } = new URL(siteUrl)

    return port ? `:${port}` : ""
  } catch {
    // A malformed site URL is not worth failing a link over.
    return ""
  }
}

/**
 * The URL a shopper visits for a storefront hostname, for this environment.
 *
 * The database stores the production hostname (`acme.bikry.store`), but a
 * local development server serves the same store at `acme.localhost:3000`, and
 * the production address is HTTPS rather than the HTTP the dashboard links were
 * hardcoding. This is the outbound counterpart to `devHostToRegistryHost`,
 * which only translates inbound requests.
 */
export function storefrontUrl(hostname: string): string {
  const normalized = normalizeHost(hostname)

  const host =
    process.env.NODE_ENV !== "production" &&
    normalized.endsWith(`.${PLATFORM_DOMAIN}`)
      ? `${normalized.slice(0, -(PLATFORM_DOMAIN.length + 1))}.localhost`
      : normalized

  const isLocal =
    host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1"

  // Only a local host inherits the dev port. A real storefront host is served
  // on 443 whatever port the marketing site happens to be configured with.
  return isLocal ? `http://${host}${sitePort()}` : `https://${host}`
}

/**
 * The origin the shopper actually used, for same-storefront redirects.
 *
 * `storefrontUrl` builds the canonical production address (HTTPS, no port),
 * which is right for links sent elsewhere but wrong for sending a shopper
 * back to the page they are already on: a storefront reached over plain
 * HTTP or a non-standard port (custom domain before its certificate, local
 * preview) would be redirected to an HTTPS address that may not answer.
 * The host is re-derived from the normalized hostname and only the port is
 * carried over from the header, so a crafted Host cannot inject a path.
 */
export function requestStorefrontOrigin(headers: Headers): string {
  const rawHost = headers.get("host") ?? ""
  const hostname = normalizeHost(rawHost)
  const portMatch = rawHost.trim().match(/:(\d{1,5})$/)
  const port = portMatch ? `:${portMatch[1]}` : ""
  const forwarded = headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
  const proto =
    forwarded === "http" || forwarded === "https"
      ? forwarded
      : port
        ? "http"
        : "https"
  return `${proto}://${hostname}${port}`
}
