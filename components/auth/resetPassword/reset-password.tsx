"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { HugeiconsIcon } from "@hugeicons/react"
import { CheckmarkCircle01Icon, EyeIcon, EyeOffIcon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

const resetPasswordSchema = z
  .object({
    password: z.string().min(8, "Password must be at least 8 characters"),
    confirmPassword: z.string().min(1, "Please confirm your password"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  })

type ResetPasswordValues = z.infer<typeof resetPasswordSchema>

const passwordStrength = (password: string) => {
  let score = 0
  if (password.length >= 8) score += 1
  if (/[A-Z]/.test(password)) score += 1
  if (/\d/.test(password)) score += 1
  if (/[^A-Za-z0-9]/.test(password)) score += 1
  return score
}

const STRENGTH_LABELS = ["Weak", "Fair", "Good", "Strong"]

const PASSWORD_REQUIREMENTS = [
  { label: "At least 8 characters", test: (p: string) => p.length >= 8 },
  { label: "One uppercase letter", test: (p: string) => /[A-Z]/.test(p) },
  { label: "One number", test: (p: string) => /\d/.test(p) },
]

const ResetPassword = () => {
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: {
      password: "",
      confirmPassword: "",
    },
  })

  const password = watch("password")
  const strength = useMemo(() => passwordStrength(password), [password])

  const onSubmit = (values: ResetPasswordValues) => {
    // TODO: wire up to real password reset
    console.log("reset-password values:", values)
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10">
      {/* Soft warm glow rising from behind the bottom of the card */}
      <div
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-[62%] h-130 w-190 -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[#FF5C00]/25 blur-[110px]"
      />

      <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)] sm:p-10">
        <div className="mb-8">
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Create a new password.
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            Use a strong password you haven&rsquo;t used before.
          </p>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Label htmlFor="new-password" className="text-white">
              New password
            </Label>
            <div className="relative">
              <Input
                id="new-password"
                type={showPassword ? "text" : "password"}
                placeholder="••••••••"
                autoComplete="new-password"
                aria-invalid={Boolean(errors.password)}
                className="h-11 rounded-lg border-white/15 bg-white/3 pr-11 text-white md:text-base tracking-[0.2em] placeholder:text-base md:placeholder:text-base placeholder:tracking-[0.2em] placeholder:text-white/35 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
                {...register("password")}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-white/40 transition-colors hover:text-white/70"
              >
                <HugeiconsIcon icon={showPassword ? EyeOffIcon : EyeIcon} className="size-4" />
              </button>
            </div>

            {/* Password strength meter */}
            {password.length > 0 && (
              <div className="mt-1 flex items-center gap-2.5">
                <div aria-hidden className="flex flex-1 items-center gap-1">
                  {Array.from({ length: 4 }, (_, i) => (
                    <span
                      key={i}
                      className={`h-1 flex-1 rounded-full transition-colors ${
                        i < strength ? "bg-[#FF5C00]" : "bg-white/15"
                      }`}
                    />
                  ))}
                </div>
                <span
                  className={`text-xs font-medium ${
                    strength >= 3 ? "text-emerald-400" : "text-white/50"
                  }`}
                >
                  {STRENGTH_LABELS[strength]}
                </span>
              </div>
            )}
            {errors.password && (
              <p role="alert" className="text-sm text-red-400">
                {errors.password.message}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="confirm-password" className="text-white">
              Confirm new password
            </Label>
            <div className="relative">
              <Input
                id="confirm-password"
                type={showConfirmPassword ? "text" : "password"}
                placeholder="••••••••"
                autoComplete="new-password"
                aria-invalid={Boolean(errors.confirmPassword)}
                className="h-11 rounded-lg border-white/15 bg-white/3 pr-11 text-white md:text-base tracking-[0.2em] placeholder:text-base md:placeholder:text-base placeholder:tracking-[0.2em] placeholder:text-white/35 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
                {...register("confirmPassword")}
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword((v) => !v)}
                aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-white/40 transition-colors hover:text-white/70"
              >
                <HugeiconsIcon
                  icon={showConfirmPassword ? EyeOffIcon : EyeIcon}
                  className="size-4"
                />
              </button>
            </div>
            {errors.confirmPassword && (
              <p role="alert" className="text-sm text-red-400">
                {errors.confirmPassword.message}
              </p>
            )}
          </div>

          {/* Password requirements checklist */}
          {password.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {PASSWORD_REQUIREMENTS.map((req) => {
                const met = req.test(password)
                return (
                  <li key={req.label} className="flex items-center gap-2 text-sm">
                    <HugeiconsIcon
                      icon={CheckmarkCircle01Icon}
                      className={`size-4 ${
                        met ? "text-[#FF5C00]" : "text-white/25"
                      }`}
                    />
                    <span className={met ? "text-white/80" : "text-white/40"}>{req.label}</span>
                  </li>
                )
              })}
            </ul>
          )}

          <Button
            type="submit"
            disabled={isSubmitting}
            className="mt-2 h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {isSubmitting ? "Resetting…" : "Reset Password"}
          </Button>
        </form>

        <div className="mt-8 text-center text-sm">
          <Link
            href="/login"
            className="font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            Back to sign in
          </Link>
        </div>
      </div>
    </div>
  )
}

export default ResetPassword;
