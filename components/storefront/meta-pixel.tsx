"use client"

import { useEffect } from "react"

import { conversionConsentAllows, trackMetaEvent } from "@/lib/conversions/events"

/**
 * The storefront's Meta Pixel, mounted by the page.
 *
 * Renders nothing. Two mount points, because they fire different events at
 * different moments: the storefront fires PageView on load, and the order page
 * fires Purchase once - with the same `event_id` the server sent, so Meta keeps
 * one conversion rather than two.
 */

/** Fires PageView, when the store has tracking on and consent allows it. */
export function StorefrontMetaPixel({
  pixelId,
  consentMode,
}: {
  pixelId: string
  consentMode: string
}) {
  useEffect(() => {
    if (!conversionConsentAllows(consentMode)) {
      return
    }

    trackMetaEvent("PAGE_VIEW", pixelId)
  }, [pixelId, consentMode])

  return null
}

/**
 * Fires Purchase for a paid order.
 *
 * Only rendered for an order that is actually paid: the server has already sent
 * the authoritative copy, and this is the browser half Meta matches it against.
 */
export function StorefrontMetaPurchase({
  pixelId,
  consentMode,
  eventId,
  valueMinor,
  currency,
}: {
  pixelId: string
  consentMode: string
  eventId: string
  valueMinor: number
  currency: string
}) {
  useEffect(() => {
    if (!conversionConsentAllows(consentMode)) {
      return
    }

    trackMetaEvent("PURCHASE", pixelId, { eventId, valueMinor, currency })
  }, [pixelId, consentMode, eventId, valueMinor, currency])

  return null
}
