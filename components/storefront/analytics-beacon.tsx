"use client"

import { useEffect } from "react"

import { flushStorefrontEvents, trackStorefrontEvent } from "@/lib/analytics/client"

/**
 * Records one page view per storefront render, and flushes on the way out.
 *
 * Deliberately a component rather than a call in the page: the storefront is a
 * server component, and firing a beacon needs the browser. Nothing here renders.
 */
export function StorefrontAnalytics({ path }: { path: string }) {
  useEffect(() => {
    trackStorefrontEvent("PAGE_VIEW", path)

    // A shopper who closes the tab should still be counted. `pagehide` is the
    // one that fires on mobile Safari, where `unload` does not.
    window.addEventListener("pagehide", flushStorefrontEvents)

    return () => {
      window.removeEventListener("pagehide", flushStorefrontEvents)
      flushStorefrontEvents()
    }
  }, [path])

  return null
}
