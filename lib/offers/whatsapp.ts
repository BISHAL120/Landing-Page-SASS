import { normalizeBdPhone } from "@/lib/locale/bd"

export function whatsappDigits(phone: string | null | undefined): string | null {
  if (!phone) {
    return null
  }

  const normalized = normalizeBdPhone(phone)

  return normalized ? normalized.replace(/^\+/, "") : null
}

/**
 * wa.me link with a prepared message. Numbers must be digits only (no '+').
 */
export function buildWhatsAppUrl(
  phone: string | null | undefined,
  message: string
): string | null {
  const digits = whatsappDigits(phone)

  if (!digits) {
    return null
  }

  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`
}

export function productEnquiryMessage(input: {
  storeName: string
  productTitle: string
  priceLabel: string
  url: string
}): string {
  return `Hi ${input.storeName}, I'm interested in ${input.productTitle} (${input.priceLabel}). ${input.url}`
}

export function storeEnquiryMessage(input: {
  storeName: string
  url: string
}): string {
  return `Hi ${input.storeName}, I have a question about your store. ${input.url}`
}

export function recoveryMessage(input: {
  storeName: string
  name: string
  productTitle?: string | null
  storefrontUrl?: string | null
}): string {
  const product = input.productTitle ? ` about ${input.productTitle}` : ""
  const url = input.storefrontUrl ? ` ${input.storefrontUrl}` : ""

  return `Hi ${input.name}, this is ${input.storeName}. You started an order${product} — can we help you finish it?${url}`
}

/**
 * A server-safe absolute URL for a storefront host. Accepts either a bare
 * hostname from the resolver or an already-absolute URL from the editor.
 */
export function storefrontAbsoluteUrl(hostname: string): string {
  const trimmed = hostname.trim()

  if (!trimmed) {
    return ""
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed
  }

  return `https://${trimmed}`
}
