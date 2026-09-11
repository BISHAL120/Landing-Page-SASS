/**
 * Cookie names owned by this application (as opposed to Supabase's `sb-*`).
 */

/**
 * Records whether the user asked to stay signed in.
 *
 * Supabase's SSR helpers pin auth cookies to a 400-day maxAge, so "remember me"
 * cannot be expressed through cookie options. Instead the preference is stored
 * here and the auth cookies are rewritten as session cookies on each refresh
 * when it is off (see lib/supabase/proxy.ts).
 */
export const REMEMBER_ME_COOKIE = "lc-remember-me"

/**
 * The address a just-created, unconfirmed account belongs to.
 *
 * The verify-email page needs it to offer a "resend" button, but carrying it in
 * the URL put PII in browser history, server logs and Referer headers. A
 * short-lived, httpOnly cookie scoped to that one page keeps it out of all
 * three while still being readable server-side on that page.
 */
export const SIGNUP_EMAIL_COOKIE = "lc-signup-email"
