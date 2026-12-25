"use client"

import { useState } from "react"
import Link from "next/link"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { HugeiconsIcon } from "@hugeicons/react"
import { Key02Icon, Shield01Icon } from "@hugeicons/core-free-icons"

import { BrandLogo } from "@/components/brand"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { requestPasswordReset } from "@/lib/auth/actions"
import {
  forgotPasswordSchema,
  type ForgotPasswordValues,
} from "@/lib/auth/schema"

const ForgotPassword = () => {
  const [serverError, setServerError] = useState<string | null>(null)
  const [isSent, setIsSent] = useState(false)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: {
      email: "",
    },
  })

  const onSubmit = async (values: ForgotPasswordValues) => {
    setServerError(null)

    const result = await requestPasswordReset(values)

    if (!result.ok) {
      setServerError(result.error)
      return
    }

    setIsSent(true)
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10">
      {/* Soft warm glow rising from behind the bottom of the card */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-[62%] left-1/2 h-[520px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[#FF5C00]/25 blur-[110px]"
      />

      <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)] sm:p-10">
        <BrandLogo height={36} className="mx-auto mb-6" />

        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-6 flex size-14 items-center justify-center rounded-full border border-[#FF5C00]/40 bg-[#FF5C00]/10">
            <HugeiconsIcon icon={Key02Icon} className="size-6 text-[#FF5C00]" />
          </div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Forgot your password?
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            Enter your email and we&rsquo;ll send you a reset link.
          </p>
        </div>

        <form
          onSubmit={handleSubmit(onSubmit)}
          noValidate
          className="flex flex-col gap-5"
        >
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

          {serverError && (
            <p role="alert" className="text-sm text-red-400">
              {serverError}
            </p>
          )}

          {isSent && (
            <p role="status" className="text-sm text-emerald-400">
              If an account exists for that address, a reset link is on its way.
            </p>
          )}

          <Button
            type="submit"
            disabled={isSubmitting}
            className="mt-2 h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {isSubmitting ? "Sending…" : "Send Reset Link"}
          </Button>
        </form>

        <div className="mt-8 flex items-center gap-4">
          <div className="h-px flex-1 bg-white/10" />
          <span className="text-xs text-white/55">or</span>
          <div className="h-px flex-1 bg-white/10" />
        </div>

        <div className="mt-6 text-center text-sm">
          <Link
            href="/login"
            className="rounded-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
          >
            Back to sign in
          </Link>
        </div>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-white/55">
          <HugeiconsIcon icon={Shield01Icon} className="size-3.5" />
          <span>For security, the link expires in 60 minutes.</span>
        </div>
      </div>
    </div>
  )
}

export default ForgotPassword
