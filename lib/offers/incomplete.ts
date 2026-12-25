import { z } from "zod"

import { BD_PHONE_ERROR, normalizeBdPhone } from "@/lib/locale/bd"

import { buildWhatsAppUrl, recoveryMessage } from "./whatsapp"

/**
 * The storefront capture payload: only the shopper's name and a valid BD
 * phone, plus optional cart context. No email, payment provider or order data.
 */
export const incompleteOrderCaptureSchema = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(200),
  phone: z
    .string()
    .trim()
    .max(40)
    .refine((value) => normalizeBdPhone(value) !== null, BD_PHONE_ERROR)
    .transform((value) => normalizeBdPhone(value)!),
  variantId: z.string().uuid().optional(),
  quantity: z.number().int().min(1).max(10).optional(),
})

export type IncompleteOrderCapture = z.infer<typeof incompleteOrderCaptureSchema>

export function recoveryCallHref(phone: string): string {
  return `tel:${phone}`
}

export function recoveryWhatsAppHref(input: {
  phone: string
  name: string
  storeName: string
  productTitle?: string | null
  storefrontUrl?: string | null
}): string | null {
  return buildWhatsAppUrl(
    input.phone,
    recoveryMessage({
      storeName: input.storeName,
      name: input.name,
      productTitle: input.productTitle ?? null,
      storefrontUrl: input.storefrontUrl ?? null,
    })
  )
}
