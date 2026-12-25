import { z } from "zod"

import { BD_PHONE_ERROR, normalizeBdPhone } from "@/lib/locale/bd"

import { ORDER_CONFIRMATION_STATES } from "./workflow"

export const orderConfirmationStateSchema = z.enum(ORDER_CONFIRMATION_STATES)

export const orderConfirmationInputSchema = z.object({
  state: orderConfirmationStateSchema,
  note: z.string().trim().max(2000, "Keep the note under 2000 characters").optional(),
})

export const orderCallLogInputSchema = z.object({
  note: z.string().trim().max(2000, "Keep the note under 2000 characters"),
  nextState: orderConfirmationStateSchema.optional(),
})

export const bulkConfirmInputSchema = z.object({
  orderIds: z
    .array(z.string().uuid())
    .min(1, "Select at least one order")
    .max(200, "Select 200 orders or fewer at a time"),
  note: z.string().trim().max(2000).optional(),
})

export const blockedPhoneInputSchema = z.object({
  phone: z
    .string()
    .trim()
    .min(1, "Enter a phone number")
    .max(40, "That phone number is too long")
    .refine((value) => normalizeBdPhone(value) !== null, BD_PHONE_ERROR)
    .transform((value) => normalizeBdPhone(value) as string),
  reason: z
    .string()
    .trim()
    .max(200, "Keep the reason under 200 characters")
    .optional(),
})

export type OrderConfirmationInput = z.infer<typeof orderConfirmationInputSchema>
export type OrderCallLogInput = z.infer<typeof orderCallLogInputSchema>
export type BulkConfirmInput = z.infer<typeof bulkConfirmInputSchema>
export type BlockedPhoneInput = z.infer<typeof blockedPhoneInputSchema>
