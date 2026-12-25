"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Controller, useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { HugeiconsIcon } from "@hugeicons/react"
import { EyeIcon, EyeOffIcon, LockIcon } from "@hugeicons/core-free-icons"

import { BrandLogo } from "@/components/brand"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { signUp } from "@/lib/auth/actions"
import { signUpSchema, type SignUpValues } from "@/lib/auth/schema"

const passwordStrength = (password: string) => {
  let score = 0
  if (password.length >= 8) score += 1
  if (password.length >= 12) score += 1
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1
  if (/\d/.test(password)) score += 1
  if (/[^A-Za-z0-9]/.test(password)) score += 1
  return score
}

const STRENGTH_LABELS = [
  "Weak",
  "Fair",
  "Good",
  "Strong",
  "Strong",
  "Very strong",
]

const SignUp = ({
  redirectTo,
  chosenPlan = null,
}: {
  redirectTo?: string
  /** The plan picked on the pricing page, shown back before the form. */
  chosenPlan?: {
    name: string
    price: string
    periodLabel: string
    paid: boolean
  } | null
}) => {
  const router = useRouter()
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)

  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignUpValues>({
    resolver: zodResolver(signUpSchema),
    defaultValues: {
      fullName: "",
      email: "",
      phone: "",
      password: "",
      confirmPassword: "",
      agreeToTerms: false,
    },
  })

  const password = useWatch({ control, name: "password" })
  const strength = useMemo(() => passwordStrength(password), [password])

  const onSubmit = async (values: SignUpValues) => {
    setServerError(null)

    const result = await signUp(values, redirectTo)

    if (!result.ok) {
      setServerError(result.error)
      return
    }

    // No email in the URL: the address is stored in a short-lived, httpOnly
    // cookie by the action and read back server-side by /verify-email. Putting
    // it here would leave PII in history, logs and Referer headers.
    router.push("/verify-email")
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10">
      {/* Soft warm glow rising from behind the bottom of the card */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-[62%] left-1/2 h-[520px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[#FF5C00]/25 blur-[110px]"
      />

      <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)] sm:p-10">
        <BrandLogo height={36} className="mb-6" />

        <div className="mb-8">
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Create your account
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            Start building your storefront today.
          </p>
        </div>

        {/* What they picked on the pricing page. Shown back to them so the
            choice is not silently carried, and so the next screen's plan step
            is not a surprise. */}
        {chosenPlan && (
          <div className="mb-6 rounded-lg border border-[#FF5C00]/30 bg-[#FF5C00]/[0.06] px-3.5 py-3">
            <p className="text-xs text-white/55">Selected plan</p>
            <p className="mt-0.5 text-sm font-medium text-white">
              {chosenPlan.name}
              {chosenPlan.price && (
                <span className="text-white/60">
                  {" · "}
                  {chosenPlan.price}
                  {chosenPlan.periodLabel}
                </span>
              )}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-white/55">
              {chosenPlan.paid
                ? "Starts with a 14-day free trial. You will set up your store next."
                : "You will name your workspace next, and can change plan there."}
            </p>
          </div>
        )}

        <form
          onSubmit={handleSubmit(onSubmit)}
          noValidate
          className="flex flex-col gap-5"
        >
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
              className="h-11 rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/50 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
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
              className="h-11 rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/50 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
              {...register("email")}
            />
            {errors.email && (
              <p role="alert" className="text-sm text-red-400">
                {errors.email.message}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="phone" className="text-white">
              Mobile number
            </Label>
            <Input
              id="phone"
              type="tel"
              placeholder="01XXXXXXXXX"
              autoComplete="tel"
              inputMode="tel"
              aria-invalid={Boolean(errors.phone)}
              className="h-11 rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/50 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
              {...register("phone")}
            />
            {errors.phone && (
              <p role="alert" className="text-sm text-red-400">
                {errors.phone.message}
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
                className="h-11 rounded-lg border-white/15 bg-white/[0.03] pr-11 tracking-[0.2em] text-white placeholder:text-base placeholder:tracking-[0.2em] placeholder:text-white/50 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30 md:text-base md:placeholder:text-base"
                {...register("password")}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-white/55 transition-colors hover:text-white/80 focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-[#FF5C00]"
              >
                <HugeiconsIcon
                  icon={showPassword ? EyeOffIcon : EyeIcon}
                  className="size-4"
                />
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
            <Label htmlFor="confirm-password" className="text-white">
              Confirm password
            </Label>
            <div className="relative">
              <Input
                id="confirm-password"
                type={showConfirmPassword ? "text" : "password"}
                placeholder="••••••••"
                autoComplete="new-password"
                aria-invalid={Boolean(errors.confirmPassword)}
                className="h-11 rounded-lg border-white/15 bg-white/[0.03] pr-11 tracking-[0.2em] text-white placeholder:text-base placeholder:tracking-[0.2em] placeholder:text-white/50 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30 md:text-base md:placeholder:text-base"
                {...register("confirmPassword")}
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword((v) => !v)}
                aria-label={
                  showConfirmPassword
                    ? "Hide confirm password"
                    : "Show confirm password"
                }
                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-white/55 transition-colors hover:text-white/80 focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-[#FF5C00]"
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

          <div className="flex flex-col gap-2">
            {/* The checkbox is the only thing inside the label, so clicking the
                Terms/Privacy links no longer toggles it through the label's
                implicit control activation. The visible text lives in a <p>
                beside the control. */}
            <div className="flex items-start gap-2.5">
              <label
                htmlFor="agree-to-terms"
                className="mt-0.5 flex cursor-pointer items-center"
              >
                <Controller
                  control={control}
                  name="agreeToTerms"
                  render={({ field }) => (
                    <Checkbox
                      id="agree-to-terms"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      aria-label="I agree to the Terms of Service and Privacy Policy"
                      className="data-checked:border-[#FF5C00] data-checked:bg-[#FF5C00]"
                    />
                  )}
                />
              </label>
              <p className="text-sm text-white/80">
                I agree to the{" "}
                <Link
                  href="/terms"
                  className="rounded-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
                >
                  Terms of Service
                </Link>{" "}
                and{" "}
                <Link
                  href="/privacy"
                  className="rounded-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
                >
                  Privacy Policy
                </Link>
              </p>
            </div>
            {errors.agreeToTerms && (
              <p role="alert" className="text-sm text-red-400">
                {errors.agreeToTerms.message}
              </p>
            )}
          </div>

          {serverError && (
            <p role="alert" className="text-sm text-red-400">
              {serverError}
            </p>
          )}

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
            className="rounded-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
          >
            Sign in
          </Link>
        </div>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-white/55">
          <HugeiconsIcon icon={LockIcon} className="size-3.5" />
          <span>Secure sign up</span>
        </div>
      </div>
    </div>
  )
}

export default SignUp
