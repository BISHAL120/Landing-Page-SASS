/**
 * Guards for redirect targets supplied by the browser.
 *
 * Anything that is not a plain same-origin path is rejected, so `next=` cannot
 * be turned into an open redirect or a protocol-relative URL.
 */
export function isSafeRelativePath(
  path: string | null | undefined
): path is string {
  if (!path || !path.startsWith("/")) {
    return false
  }

  // The URL parser strips tab, newline and carriage return before it resolves
  // anything, so "/\t/evil.com" is read as the protocol-relative "//evil.com"
  // and navigates off-site even though it starts with a single slash.
  // Backslashes are normalised to slashes by the same parser. Refusing them
  // outright is simpler than trying to normalise the way each browser does.
  if (/[\u0000-\u001f\u007f\\]/.test(path)) {
    return false
  }

  // "//evil.com" is protocol-relative, so it must be refused despite starting
  // with a slash.
  if (path.startsWith("//")) {
    return false
  }

  // Last line of defence: whatever it looks like, it has to resolve to a path
  // on a placeholder origin rather than to a host of its own.
  try {
    const candidate = new URL(path, "https://relative.invalid")

    return candidate.origin === "https://relative.invalid"
  } catch {
    return false
  }
}

/**
 * Resolves the public origin a request arrived on.
 *
 * In standalone/container deployments Next derives `request.url` from the
 * bind address (0.0.0.0), so building a browser redirect from it sends the
 * visitor to an unreachable host. The configured site URL is the canonical
 * public origin; forwarded headers cover proxies when it is absent.
 */
export function resolveRequestOrigin(input: {
  siteUrl?: string | null
  forwardedHost?: string | null
  forwardedProto?: string | null
  host?: string | null
  fallback: string
}): string {
  const configured = input.siteUrl?.trim()
  if (configured) {
    try {
      return new URL(configured).origin
    } catch {
      // Malformed configuration: fall through to the request headers.
    }
  }

  const host =
    input.forwardedHost?.split(",")[0]?.trim() ||
    input.host?.split(",")[0]?.trim()

  if (host) {
    const protocol =
      input.forwardedProto?.split(",")[0]?.trim() ||
      (() => {
        try {
          return new URL(input.fallback).protocol.replace(/:$/, "")
        } catch {
          return "http"
        }
      })()

    return `${protocol}://${host}`
  }

  return input.fallback
}

/**
 * Resolves a redirect target against a known origin, discarding anything that
 * escapes it.
 */
export function resolveRedirectTarget(
  next: string | null,
  origin: string,
  fallback: string
): string {
  if (!next) {
    return fallback
  }

  try {
    const candidate = new URL(next, origin)

    if (candidate.origin !== origin) {
      return fallback
    }

    return `${candidate.pathname}${candidate.search}`
  } catch {
    return fallback
  }
}
