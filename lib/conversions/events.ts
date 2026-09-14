"use client"

import type { ConversionEventName } from "./types"

/**
 * The storefront's Meta Pixel.
 *
 * Requirement 18.4: the Pixel loader is platform-controlled. Nothing here
 * accepts merchant JavaScript - a merchant supplies a numeric Pixel id, and the
 * platform decides what is loaded and when. Only the Pixel id is ever exposed;
 * the Conversions API token stays server-side.
 *
 * Consent is checked here as well as at the CAPI end, because the browser is
 * where an advertising cookie would be set. A store set to REQUIRED loads
 * nothing without an explicit advertising or marketing grant.
 */

const PIXEL_SCRIPT_SRC = "https://connect.facebook.net/en_US/fbevents.js"

/** The same cookie the analytics beacon reads; one consent choice for the store. */
const CONSENT_COOKIE = "bikry_consent"

const META_EVENT_NAMES: Record<ConversionEventName, string> = {
  PAGE_VIEW: "PageView",
  VIEW_CONTENT: "ViewContent",
  ADD_TO_CART: "AddToCart",
  INITIATE_CHECKOUT: "InitiateCheckout",
  PURCHASE: "Purchase",
}

type FbqCall = (...args: unknown[]) => void

type Fbq = FbqCall & {
  queue: unknown[]
  loaded: boolean
  version: string
  push: FbqCall
}

type PixelWindow = Window & { fbq?: Fbq; _fbq?: Fbq }

/** Pixel ids already initialised, so a second event does not re-init. */
const initialised = new Set<string>()

function consentState(): Record<string, boolean> {
  try {
    const match = document.cookie.match(
      new RegExp(`(?:^|; )${CONSENT_COOKIE}=([^;]*)`)
    )

    if (!match?.[1]) {
      return {}
    }

    const parsed = JSON.parse(decodeURIComponent(match[1])) as unknown

    if (typeof parsed !== "object" || parsed === null) {
      return {}
    }

    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [
        key,
        value === true,
      ])
    )
  } catch {
    return {}
  }
}

/**
 * Whether an advertising event may be sent for this visitor.
 *
 * Matches `conversion_consent_allows` on the server, so the browser and the
 * server agree on one answer rather than sending from one and withholding from
 * the other.
 */
export function conversionConsentAllows(mode: string): boolean {
  if (typeof window === "undefined") {
    return false
  }

  if (mode !== "REQUIRED") {
    return true
  }

  const consent = consentState()

  return consent.advertising === true || consent.marketing === true
}

/** Injects the loader and initialises the Pixel once per page. */
function ensurePixel(pixelId: string): Fbq | null {
  if (typeof window === "undefined") {
    return null
  }

  const target = window as PixelWindow

  if (!target.fbq) {
    const fbq = ((...args: unknown[]) => {
      const withMethod = fbq as Fbq & { callMethod?: FbqCall }

      if (withMethod.callMethod) {
        withMethod.callMethod(...args)
      } else {
        fbq.queue.push(args)
      }
    }) as Fbq

    fbq.queue = []
    fbq.loaded = true
    fbq.version = "2.0"
    fbq.push = fbq as unknown as FbqCall

    target.fbq = fbq
    target._fbq = fbq

    const script = document.createElement("script")
    script.async = true
    script.src = PIXEL_SCRIPT_SRC
    document.head.appendChild(script)
  }

  if (!initialised.has(pixelId)) {
    target.fbq("init", pixelId)
    initialised.add(pixelId)
  }

  return target.fbq ?? null
}

export type MetaEventOptions = {
  /** The shared id, so the server copy deduplicates against this one. */
  eventId?: string
  valueMinor?: number | null
  currency?: string | null
}

/** Sends one event, when consent permits. Never throws. */
export function trackMetaEvent(
  name: ConversionEventName,
  pixelId: string,
  options: MetaEventOptions = {}
): void {
  try {
    const fbq = ensurePixel(pixelId)

    if (!fbq) {
      return
    }

    const data: Record<string, unknown> = {}

    if (typeof options.valueMinor === "number") {
      data.value = options.valueMinor / 100
    }

    if (options.currency) {
      data.currency = options.currency
    }

    // The options object is what carries `eventID`. Meta collapses this browser
    // event with the server one when both arrive with the same id, which is what
    // keeps a paid order to a single conversion.
    fbq(
      "track",
      META_EVENT_NAMES[name],
      data,
      options.eventId ? { eventID: options.eventId } : undefined
    )
  } catch {
    // A tracking failure must never affect the shopper's page.
  }
}
