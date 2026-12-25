"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { HugeiconsIcon } from "@hugeicons/react"
import { Shield01Icon, TwoFactorAccessIcon } from "@hugeicons/core-free-icons"

import { BrandLogo } from "@/components/brand"
import { Button } from "@/components/ui/button"
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp"
import { verifyMfa } from "@/lib/auth/actions"
import { verifyCodeSchema, type VerifyCodeValues } from "@/lib/auth/schema"

const TwoFactorAuthentication = ({
  redirectTo = "/onboarding",
}: {
  redirectTo?: string
}) => {
  const router = useRouter()
  const [serverError, setServerError] = useState<string | null>(null)

  const {
    control,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<VerifyCodeValues>({
    resolver: zodResolver(verifyCodeSchema),
    defaultValues: {
      code: "",
    },
  })

  const code = useWatch({ control, name: "code" })

  const onSubmit = async (values: VerifyCodeValues) => {
    setServerError(null)

    const result = await verifyMfa(values)

    if (!result.ok) {
      setServerError(result.error)
      setValue("code", "")
      return
    }

    router.push(redirectTo)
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
              icon={TwoFactorAccessIcon}
              className="size-6 text-[#FF5C00]"
            />
          </div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Two-factor authentication
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            Enter the code from your authenticator app.
          </p>
        </div>

        <form
          onSubmit={handleSubmit(onSubmit)}
          noValidate
          className="flex flex-col gap-5"
        >
          <div className="flex flex-col items-center gap-2">
            <InputOTP
              maxLength={6}
              value={code}
              onChange={(value) =>
                setValue("code", value, { shouldValidate: true })
              }
              aria-label="Six-digit authentication code"
              aria-invalid={Boolean(errors.code)}
              containerClassName="justify-center"
            >
              <InputOTPGroup className="gap-2.5">
                {Array.from({ length: 6 }, (_, i) => (
                  <InputOTPSlot
                    key={i}
                    index={i}
                    className="size-11 rounded-lg border-l border-white/15 bg-white/[0.03] text-base text-white data-[active=true]:border-[#FF5C00] data-[active=true]:ring-[#FF5C00]/30"
                  />
                ))}
              </InputOTPGroup>
            </InputOTP>
            {errors.code && (
              <p role="alert" className="text-sm text-red-400">
                {errors.code.message}
              </p>
            )}
            {serverError && (
              <p role="alert" className="text-sm text-red-400">
                {serverError}
              </p>
            )}
          </div>

          <Button
            type="submit"
            disabled={isSubmitting}
            className="mt-2 h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {isSubmitting ? "Verifying…" : "Verify Code"}
          </Button>
        </form>

        <div className="mt-8 flex items-center gap-4">
          <div className="h-px flex-1 bg-white/10" />
          <span className="text-xs text-white/40">
            Having trouble?{" "}
            <Link
              href="/support"
              className="font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
            >
              Contact support
            </Link>
          </span>
          <div className="h-px flex-1 bg-white/10" />
        </div>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-white/40">
          <HugeiconsIcon icon={Shield01Icon} className="size-3.5" />
          <span>Your account is protected</span>
        </div>
      </div>
    </div>
  )
}

export default TwoFactorAuthentication
