"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { HugeiconsIcon } from "@hugeicons/react"
import { EyeIcon, EyeOffIcon, LockIcon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"

const signUpSchema = z.object({
  fullName: z.string().min(2, "Full name must be at least 2 characters"),
  email: z.string().min(1, "Email is required").email("Enter a valid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  agreeToTerms: z.boolean().refine((v) => v, "You must agree to the terms"),
})

type SignUpValues = z.infer<typeof signUpSchema>

const passwordStrength = (password: string) => {
  let score = 0
  if (password.length >= 8) score += 1
  if (password.length >= 12) score += 1
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1
  if (/\d/.test(password)) score += 1
  if (/[^A-Za-z0-9]/.test(password)) score += 1
  return score
}

const STRENGTH_LABELS = ["Weak", "Fair", "Good", "Strong", "Strong", "Very strong"]

const SignUp = () => {
  const [showPassword, setShowPassword] = useState(false)

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<SignUpValues>({
    resolver: zodResolver(signUpSchema),
    defaultValues: {
      fullName: "",
      email: "",
      password: "",
      agreeToTerms: false,
    },
  })

  const password = watch("password")
  const strength = useMemo(() => passwordStrength(password), [password])

  const onSubmit = (values: SignUpValues) => {
    // TODO: wire up to real authentication
    console.log("sign-up values:", values)
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10">
      {/* Soft warm glow rising from behind the bottom of the card */}
      <div
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-[62%] h-[520px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[#FF5C00]/25 blur-[110px]"
      />

      <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)] sm:p-10">
        <div className="mb-8">
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Create your account
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            Start building your storefront today.
          </p>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Label htmlFor="full-name" className="text-white">
              Full name
            </Label>
            <Input
              id="full-name"
              type="text"
              placeholder="Your name"
              autoComplete="name"
              aria-invalid={Boolean(errors.fullName)}
              className="h-11 rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/35 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
              {...register("fullName")}
            />
            {errors.fullName && (
              <p role="alert" className="text-sm text-red-400">
                {errors.fullName.message}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="email" className="text-white">
              Email address
            </Label>
            <Input
              id="email"
              type="email"
              placeholder="you@example.com"
              autoComplete="email"
              aria-invalid={Boolean(errors.email)}
              className="h-11 rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/35 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
              {...register("email")}
            />
            {errors.email && (
              <p role="alert" className="text-sm text-red-400">
                {errors.email.message}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="password" className="text-white">
              Password
            </Label>
            <div className="relative">
              <Input
                id="password"
                type={showPassword ? "text" : "password"}
                placeholder="••••••••"
                autoComplete="new-password"
                aria-invalid={Boolean(errors.password)}
                className="h-11 rounded-lg border-white/15 bg-white/[0.03] pr-11 text-white md:text-base tracking-[0.2em] placeholder:text-base md:placeholder:text-base placeholder:tracking-[0.2em] placeholder:text-white/35 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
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
                <div
                  aria-hidden
                  className="flex flex-1 items-center gap-1"
                  data-strength={strength}
                >
                  {Array.from({ length: 5 }, (_, i) => (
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
            <label className="flex cursor-pointer items-start gap-2.5">
              <Checkbox
                id="agree-to-terms"
                className="mt-0.5 data-checked:border-[#FF5C00] data-checked:bg-[#FF5C00]"
                {...register("agreeToTerms")}
              />
              <span className="text-sm text-white/80">
                I agree to the{" "}
                <Link
                  href="/terms"
                  className="font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
                >
                  Terms of Service
                </Link>{" "}
                and{" "}
                <Link
                  href="/privacy"
                  className="font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
                >
                  Privacy Policy
                </Link>
              </span>
            </label>
            {errors.agreeToTerms && (
              <p role="alert" className="text-sm text-red-400">
                {errors.agreeToTerms.message}
              </p>
            )}
          </div>

          <Button
            type="submit"
            disabled={isSubmitting}
            className="mt-2 h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {isSubmitting ? "Creating account…" : "Create Account"}
          </Button>
        </form>

        <div className="mt-8 text-center text-sm">
          <span className="text-white/50">Already have an account? </span>
          <Link
            href="/login"
            className="font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            Sign in
          </Link>
        </div>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-white/40">
          <HugeiconsIcon icon={LockIcon} className="size-3.5" />
          <span>Secure sign up</span>
        </div>
      </div>
    </div>
  )
}

export default SignUp;
