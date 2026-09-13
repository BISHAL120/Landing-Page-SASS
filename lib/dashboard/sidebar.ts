/**
 * The sidebar collapse preference.
 *
 * Stored in a cookie rather than localStorage so the server can read it while
 * rendering. A localStorage-only preference cannot be known during the first
 * render, so a collapsed sidebar would flash expanded on every page load.
 *
 * Kept in a plain module rather than beside the shell components: a Server
 * Component importing a value from a `"use client"` module receives a client
 * reference proxy instead of the value, so the comparison in the layout would
 * silently never match.
 */
export const SIDEBAR_COOKIE = "ll_sidebar"

export const SIDEBAR_COLLAPSED = "1"
export const SIDEBAR_EXPANDED = "0"

/** One year: this is a display preference, not a session. */
export const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

/**
 * Plan features the sidebar gates a navigation item on.
 *
 * Listed here rather than in the sidebar component because the sidebar is a
 * `"use client"` module: a Server Component that imports a value from one
 * receives a client reference proxy instead of the value, so the layout could
 * not build its lookup table from a constant that lives there.
 */
export const SIDEBAR_FEATURE_KEYS = ["analytics.basic"] as const

/**
 * Features named when telling a merchant what a higher plan would add.
 *
 * Shown as a sentence rather than a button: self-serve plan changes are not
 * built, so the only route is support, and an upgrade button that goes nowhere
 * is worse than a sentence.
 */
export const SIDEBAR_UPGRADE_HINT =
  "Analytics, custom domains and Meta tracking need a higher plan — see Billing."
