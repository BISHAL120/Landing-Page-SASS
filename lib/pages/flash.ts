/**
 * Query flags used to carry a confirmation across a redirect.
 *
 * In its own module rather than beside the toast component: a Server Component
 * importing a value from a `"use client"` module receives a client reference
 * proxy instead of the value, so a comparison against it on the server is
 * silently always false.
 *
 * Publishing is the only page action that navigates away, so it is the only one
 * that needs a flag. Unpublishing and restoring a version keep the merchant in
 * the editor and report themselves with a toast.
 */
export const PAGE_PUBLISHED_FLAG = "published"
export const PAGE_PUBLISHED_VALUE = "1"
