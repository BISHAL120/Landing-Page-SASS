/**
 * Cookie names and pure session-cookie parsing.
 *
 * Kept free of pg, Next and crypto imports so proxy.ts can use the format
 * check without pulling the database layer into every request. The actual
 * cookie option helpers live in lib/auth/sessions.ts, beside the session
 * lifecycle.
 */

export const SESSION_COOKIE_NAME = "bikry_session"
export const REMEMBER_ME_COOKIE = "lc-remember-me"
export const SIGNUP_EMAIL_COOKIE = "lc-signup-email"
export const RESET_TOKEN_COOKIE = "bikry_reset_token"

/**
 * 32 random bytes encoded as base64url without padding is at least 43 chars.
 * A longer token (more bytes) is still valid.
 */
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,}$/

export function isSessionTokenFormatValid(
  value: string | null | undefined
): value is string {
  return typeof value === "string" && SESSION_TOKEN_PATTERN.test(value)
}

export type SessionCookiePresence = "absent" | "malformed" | "present"

/**
 * Classifies the session cookie without consulting the database.
 *
 * Proxy runs on every matched request, including prefetches and static assets,
 * and Next's own docs say it is not the place for data fetching. The database
 * still owns validity (expiry, revocation, pending MFA); this is only enough
 * to tell "no cookie" from "a cookie that could not have been issued by us".
 */
export function classifySessionCookie(
  value: string | null | undefined
): SessionCookiePresence {
  if (value === undefined || value === null || value === "") {
    return "absent"
  }

  return isSessionTokenFormatValid(value) ? "present" : "malformed"
}
