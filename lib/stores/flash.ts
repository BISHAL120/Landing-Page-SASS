/**
 * Query flags used to carry a confirmation across a redirect.
 *
 * These live in their own module rather than alongside the toast component on
 * purpose. A Server Component importing a value from a `"use client"` module
 * receives a client reference proxy rather than the value itself, so a
 * comparison like `flag === PRODUCT_CREATED_VALUE` on the server is always
 * false — and the toast silently never renders. Plain constants must come from
 * a module that neither side marks as client-only.
 */
export const PRODUCT_CREATED_FLAG = "product"
export const PRODUCT_CREATED_VALUE = "created"
