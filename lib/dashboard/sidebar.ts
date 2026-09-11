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
