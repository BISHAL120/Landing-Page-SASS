"use client"

import { useEffect, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { WhatsappIcon } from "@hugeicons/core-free-icons"

import { trackStorefrontEvent } from "@/lib/analytics/client"
import {
  buildWhatsAppUrl,
  productEnquiryMessage,
  storeEnquiryMessage,
  storefrontAbsoluteUrl,
} from "@/lib/offers/whatsapp"
import { formatPrice } from "@/lib/stores/schema"

import { useStorefrontData, useStorefrontTheme } from "./context"

function useCurrentUrl(fallback: string): string {
  const [url, setUrl] = useState(fallback)

  useEffect(() => {
    const timer = window.setTimeout(() => setUrl(window.location.href), 0)

    return () => window.clearTimeout(timer)
  }, [])

  return url
}

function trackClick(): void {
  trackStorefrontEvent("WHATSAPP_CLICK", window.location.pathname)
}

export function StorefrontWhatsAppButton() {
  const theme = useStorefrontTheme()
  const data = useStorefrontData()
  const url = useCurrentUrl(storefrontAbsoluteUrl(data.hostname))
  const phone = data.settings.whatsappNumber

  if (!phone) {
    return null
  }

  const href = buildWhatsAppUrl(
    phone,
    storeEnquiryMessage({ storeName: data.storeName, url })
  )

  if (!href) {
    return null
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={trackClick}
      aria-label="Chat with this store on WhatsApp"
      className="fixed right-5 bottom-5 z-50 inline-flex size-12 items-center justify-center rounded-full text-white shadow-lg transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
      style={{
        backgroundColor: "#25D366",
        color: "#FFFFFF",
        boxShadow: `0 8px 24px rgba(0, 0, 0, 0.35), 0 0 0 1px ${theme.border}`,
      }}
    >
      <HugeiconsIcon icon={WhatsappIcon} className="size-6" />
    </a>
  )
}

export function ProductWhatsAppButton() {
  const theme = useStorefrontTheme()
  const data = useStorefrontData()
  const url = useCurrentUrl(storefrontAbsoluteUrl(data.hostname))
  const phone = data.settings.whatsappNumber
  const product = data.product

  if (!phone || !product) {
    return null
  }

  const variants = product.variants
  const priceLabel =
    variants.length > 0
      ? `From ${formatPrice(
          Math.min(...variants.map((variant) => variant.priceMinor)),
          product.currency
        )}`
      : formatPrice(product.priceMinor, product.currency)

  const href = buildWhatsAppUrl(
    phone,
    productEnquiryMessage({
      storeName: data.storeName,
      productTitle: product.title,
      priceLabel,
      url,
    })
  )

  if (!href) {
    return null
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={trackClick}
      className="inline-flex h-12 items-center justify-center gap-2 rounded-lg border px-5 text-sm font-medium transition-colors hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
      style={{ borderColor: theme.border, color: theme.textPrimary }}
    >
      <HugeiconsIcon icon={WhatsappIcon} className="size-5" />
      Ask on WhatsApp
    </a>
  )
}
