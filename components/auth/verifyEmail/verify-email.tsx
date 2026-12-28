"use client"

import { useState } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { Mail01Icon, Shield01Icon } from "@hugeicons/core-free-icons"

import { BrandLogo } from "@/components/brand"
import { Button } from "@/components/ui/button"
import { resendVerificationEmail } from "@/lib/auth/actions"

const VerifyEmail = ({
  email,
  isAuthenticated = false,
  emailConfigured = true,
}: {
  email: string | null
  isAuthenticated?: boolean
  emailConfigured?: boolean
}) => {
  const [serverError, setServerError] = useState<string | null>(null)
  const [isSent, setIsSent] = useState(false)
  const [isResending, setIsResending] = useState(false)

  const handleResend = async () => {
    if (!email) return

    setIsResending(true)
    setServerError(null)

    const result = await resendVerificationEmail({ email })

    setIsResending(false)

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
            <HugeiconsIcon
              icon={Mail01Icon}
              className="size-6 text-[#FF5C00]"
            />
          </div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            {emailConfigured ? "Check your email" : "Email not configured"}
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            {!emailConfigured
              ? "Your account was created, but email delivery is not configured (email_not_configured), so no confirmation email was sent."
              : email
                ? `We sent a confirmation link to ${email}.`
                : "We sent you a confirmation link."}
          </p>
        </div>

        {serverError && (
          <p role="alert" className="mb-4 text-center text-sm text-red-400">
            {serverError}
          </p>
        )}

        {isSent && (
          <p
            role="status"
            className="mb-4 text-center text-sm text-emerald-400"
          >
            Confirmation email sent again.
          </p>
        )}

        {email && emailConfigured && (
          <Button
            type="button"
            onClick={handleResend}
            disabled={isResending}
            className="h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {isResending ? "Sending…" : "Resend confirmation email"}
          </Button>
        )}

        {isAuthenticated && (
          <Button
            asChild
            className="mt-3 h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
          >
            <Link href="/onboarding">Continue to your dashboard</Link>
          </Button>
        )}

        <div className="mt-8 flex items-center gap-4">
          <div className="h-px flex-1 bg-white/10" />
          <span className="text-xs text-white/40">or</span>
          <div className="h-px flex-1 bg-white/10" />
        </div>

        <div className="mt-6 text-center text-sm">
          <Link
            href="/login"
            className="font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            Back to sign in
          </Link>
        </div>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-white/40">
          <HugeiconsIcon icon={Shield01Icon} className="size-3.5" />
          <span>Confirm your address to activate your account.</span>
        </div>
      </div>
    </div>
  )
}

export default VerifyEmail
