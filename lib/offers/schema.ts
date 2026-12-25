import { z } from "zod"

const MAX_MONEY_MAJOR_UNITS = 21_000_000

/**
 * Coupon form values. Percent is a whole number 1-100; fixed amounts, minimum
 * order and the percent cap are entered in BDT major units and converted to
 * minor units on the server. Expiry is a Dhaka wall-clock datetime-local value.
 */
export const couponFormSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(3, "Code must be at least 3 characters")
      .max(32, "Code must be 32 characters or fewer")
      .regex(
        /^[A-Za-z0-9_-]+$/,
        "Use letters, numbers, hyphens or underscores only"
      ),
    discountType: z.enum(["PERCENT", "FIXED"]),
    percentOff: z
      .number()
      .int("Percent must be a whole number")
      .min(1, "Percent must be at least 1")
      .max(100, "Percent cannot exceed 100")
      .nullable(),
    amountOff: z
      .number()
      .min(0.01, "Enter a discount amount")
      .max(MAX_MONEY_MAJOR_UNITS, "Discount amount is too large")
      .nullable(),
    minOrder: z
      .number()
      .min(0, "Minimum order cannot be negative")
      .max(MAX_MONEY_MAJOR_UNITS, "Minimum order is too large")
      .nullable(),
    maxDiscount: z
      .number()
      .min(0.01, "Cap must be greater than zero")
      .max(MAX_MONEY_MAJOR_UNITS, "Cap is too large")
      .nullable(),
    maxRedemptions: z
      .number()
      .int("Usage limit must be a whole number")
      .min(1, "Usage limit must be at least 1")
      .max(1_000_000, "Usage limit is too large")
      .nullable(),
    perPhoneLimit: z
      .number()
      .int("Per-phone limit must be a whole number")
      .min(1, "Per-phone limit must be at least 1")
      .max(1000, "Per-phone limit is too large"),
    expiresAt: z.string().max(32).optional().or(z.literal("")),
    isActive: z.boolean(),
  })
  .superRefine((value, context) => {
    if (value.discountType === "PERCENT" && value.percentOff === null) {
      context.addIssue({
        code: "custom",
        path: ["percentOff"],
        message: "Enter a percent between 1 and 100",
      })
    }

    if (value.discountType === "FIXED" && value.amountOff === null) {
      context.addIssue({
        code: "custom",
        path: ["amountOff"],
        message: "Enter a fixed discount amount in BDT",
      })
    }
  })

export type CouponFormValues = z.infer<typeof couponFormSchema>
