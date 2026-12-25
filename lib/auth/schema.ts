import { z } from "zod"

import { BD_PHONE_ERROR, normalizeBdPhone } from "@/lib/locale/bd"

/**
 * Validation contracts shared by the auth forms and the server actions.
 *
 * Keeping them here means a rule cannot drift between the browser and the
 * server - both sides import the same schema.
 */

export const emailSchema = z
  .string()
  .min(1, "Email is required")
  .email("Enter a valid email address")

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")

export const signInSchema = z.object({
  email: emailSchema,
  // Sign-in must not enforce the current password policy: an old password that
  // predates a policy change still has to be able to log in.
  password: z.string().min(1, "Password is required"),
  rememberMe: z.boolean(),
})

export const signUpSchema = z
  .object({
    fullName: z.string().min(2, "Full name must be at least 2 characters"),
    email: emailSchema,
    // Bangladesh-only launch: a BD mobile is required at signup so the
    // merchant can be reached for COD/courier/account recovery. Stored
    // normalised to +8801XXXXXXXXX by the transform.
    phone: z
      .string()
      .min(1, "Mobile number is required")
      .refine((value) => normalizeBdPhone(value) !== null, BD_PHONE_ERROR)
      .transform((value) => normalizeBdPhone(value) ?? value),
    password: passwordSchema,
    // Typed twice so a slip cannot become an account the person cannot sign in
    // to. The rule lives in the shared schema rather than only in the form, so
    // a request that omits this field is rejected server-side too - otherwise
    // the confirmation would be decorative.
    confirmPassword: z.string().min(1, "Please confirm your password"),
    agreeToTerms: z
      .boolean()
      .refine((value) => value, "You must agree to the terms"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  })

export const forgotPasswordSchema = z.object({
  email: emailSchema,
})

export const resetPasswordSchema = z
  .object({
    password: passwordSchema,
    confirmPassword: z.string().min(1, "Please confirm your password"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  })

export const verifyCodeSchema = z.object({
  code: z
    .string()
    .length(6, "Enter the 6-digit code")
    .regex(/^\d+$/, "Enter the 6-digit code"),
})

/**
 * Completing a fresh authenticator enrollment.
 *
 * Distinct from `verifyCodeSchema` because a step-up challenge picks an already
 * verified factor, while enrolling must challenge the specific factor that was
 * just created (it is `unverified` until its first correct code).
 */
export const verifyEnrollmentSchema = verifyCodeSchema.extend({
  factorId: z.string().min(1, "Authenticator details are missing"),
})

export type SignInValues = z.infer<typeof signInSchema>
export type SignUpValues = z.infer<typeof signUpSchema>
export type ForgotPasswordValues = z.infer<typeof forgotPasswordSchema>
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>
export type VerifyCodeValues = z.infer<typeof verifyCodeSchema>
export type VerifyEnrollmentValues = z.infer<typeof verifyEnrollmentSchema>
