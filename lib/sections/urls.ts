import { z } from "zod"

/**
 * Link safety for merchant-authored URLs.
 *
 * A section's link fields are free text, and published pages are served on the
 * platform's own hostnames. React already refuses to render a `javascript:`
 * URL, so the failure mode is not script execution — it is a link that silently
 * does nothing once clicked, plus `data:` and protocol-relative values that
 * send a shopper somewhere the merchant did not intend.
 *
 * Checking against a small set of allowed schemes is easier to reason about
 * than trying to enumerate the bad ones.
 */

const ALLOWED_SCHEMES = ["http:", "https:", "mailto:", "tel:"]

export function isSafeHref(value: string): boolean {
  const trimmed = value.trim()

  // Empty means "no destination chosen yet"; the renderer falls back to "#".
  if (trimmed === "") {
    return true
  }

  // "//evil.com" looks like a path but is protocol-relative: it navigates to
  // another origin entirely. A backslash counts as a slash here because browsers
  // normalise one to the other, so "\/evil.com" and "\\evil.com" resolve off-site
  // exactly as "//evil.com" does - and would slip past a check for the literal
  // two forward slashes. (`lib/auth/redirect.ts` rejects backslashes for the
  // same reason.)
  if (/^[\\/]{2}/.test(trimmed) || /^\\/.test(trimmed)) {
    return false
  }

  // Same-site paths, fragments and query-only links.
  if (/^[/#?]/.test(trimmed)) {
    return true
  }

  try {
    // The URL parser strips tab/newline characters and lowercases the scheme,
    // so "java\nscript:" and "JaVaScRiPt:" are both classified correctly.
    return ALLOWED_SCHEMES.includes(new URL(trimmed).protocol)
  } catch {
    // No scheme at all ("pricing", "about#team"): the browser resolves it as a
    // relative path, which stays on this site.
    return true
  }
}

/** The value to render. Anything unsafe becomes an inert anchor. */
export function toSafeHref(value: string): string {
  return isSafeHref(value) ? value.trim() : "#"
}

/**
 * The schema counterpart.
 *
 * Enforced in the section schemas as well as at render time so an unsafe link
 * blocks publishing with a message the merchant can act on, rather than being
 * silently rewritten to "#" on the live page.
 */
export const linkSchema = z.string().max(300).refine(isSafeHref, {
  message: "Use a link starting with https://, mailto:, a / path or #",
})
