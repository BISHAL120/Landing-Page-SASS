import type { CouponDiscountType } from "./types"

export type CouponDiscountInput = {
  discountType: CouponDiscountType
  percentOff?: number | null
  amountOffMinor?: number | null
  maxDiscountMinor?: number | null
  subtotalMinor: number
}

/**
 * Discount in minor units, mirroring create_order's SQL arithmetic.
 *
 * Percent is floored (never rounds up a discount the merchant did not intend),
 * capped, and clamped to the subtotal so a total never goes below zero. A fixed
 * coupon is likewise capped at the subtotal rather than producing a negative
 * order.
 */
export function computeCouponDiscount(input: CouponDiscountInput): number {
  const subtotal = Math.max(0, Math.floor(input.subtotalMinor))

  if (subtotal === 0) {
    return 0
  }

  let discount: number

  if (input.discountType === "PERCENT") {
    const percent = input.percentOff ?? 0

    if (!Number.isFinite(percent) || percent <= 0) {
      return 0
    }

    discount = Math.floor((subtotal * Math.min(percent, 100)) / 100)

    if (input.maxDiscountMinor !== null && input.maxDiscountMinor !== undefined) {
      discount = Math.min(discount, input.maxDiscountMinor)
    }
  } else {
    const fixed = input.amountOffMinor ?? 0

    if (!Number.isFinite(fixed) || fixed <= 0) {
      return 0
    }

    discount = fixed
  }

  return Math.max(0, Math.min(discount, subtotal))
}

export function normalizeCouponCode(value: string): string {
  return value.trim().toUpperCase()
}

export function isCouponExpired(
  expiresAt: string | null | undefined,
  now: number = Date.now()
): boolean {
  if (!expiresAt) {
    return false
  }

  const timestamp = Date.parse(expiresAt)

  return Number.isFinite(timestamp) && timestamp <= now
}

export function couponCodeErrorMessage(code: string | undefined): string | null {
  switch (code) {
    case "P0030":
      return "That coupon code is not valid."
    case "P0031":
      return "That coupon is no longer active."
    case "P0032":
      return "That coupon has expired."
    case "P0033":
      return "Your order total is below this coupon's minimum."
    case "P0034":
      return "That coupon has reached its usage limit."
    case "P0035":
      return "This coupon has already been used with this phone number."
    case "P0036":
      return "Enter a valid Bangladeshi mobile number to use this coupon."
    default:
      return null
  }
}
