/**
 * The event names, on their own so the storefront bundle does not pull in zod.
 *
 * The beacon runs on every storefront page load, and the validation schema - and
 * therefore the whole validator library - belongs to the server. Keeping the
 * names in this module is what lets the browser send the same strings the server
 * refuses anything outside of.
 */
export const STOREFRONT_EVENT_NAMES = [
  "PAGE_VIEW",
  "VIEW_CONTENT",
  "ADD_TO_CART",
  "INITIATE_CHECKOUT",
  "WHATSAPP_CLICK",
] as const

export type StorefrontEventName = (typeof STOREFRONT_EVENT_NAMES)[number]
