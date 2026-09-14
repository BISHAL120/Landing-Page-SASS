"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Copy01Icon,
  Shield01Icon,
  TwoFactorAccessIcon,
} from "@hugeicons/core-free-icons"

import { BrandLogo } from "@/components/brand"
import { Button } from "@/components/ui/button"
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp"
import {
  enrollMfa,
  removeMfaFactor,
  verifyEnrollment,
  type MfaEnrollment,
} from "@/lib/auth/actions"
import type { MfaFactor } from "@/lib/auth/session"
import { cn } from "@/lib/utils"

/**
 * Authenticator enrollment and management.
 *
 * Two states: a list of what is already enrolled, or an in-progress enrollment
 * (QR, secret, and a code to prove the app was set up). A fresh factor is
 * `unverified` until its first correct code, which is why this cannot reuse the
 * step-up challenge — see `verifyEnrollment`.
 */
const AccountSecurity = ({
  factors,
  hasVerifiedFactor,
  redirectTo = "/dashboard",
  notice = null,
}: {
  factors: MfaFactor[]
  hasVerifiedFactor: boolean
  redirectTo?: string
  /** Why the visitor was sent here, when they were sent from somewhere else. */
  notice?: string | null
}) => {
  const router = useRouter()
  const [enrollment, setEnrollment] = useState<MfaEnrollment | null>(null)
  const [code, setCode] = useState("")
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [isPending, startTransition] = useTransition()

  const clear = () => {
    setError(null)
    setMessage(null)
  }

  const beginEnrollment = () => {
    clear()

    startTransition(async () => {
      const result = await enrollMfa()

      if (!result.ok) {
        setError(result.error)
        return
      }

      setCode("")
      setEnrollment(result.data)
    })
  }

  const confirmEnrollment = () => {
    if (!enrollment) {
      return
    }

    clear()

    startTransition(async () => {
      const result = await verifyEnrollment({
        factorId: enrollment.factorId,
        code,
      })

      if (!result.ok) {
        setError(result.error)
        setCode("")
        return
      }

      setEnrollment(null)
      setMessage("Authenticator enabled.")
      // The session is aal2 now; go back to where the guard sent us from.
      router.push(redirectTo)
      router.refresh()
    })
  }

  const cancelEnrollment = () => {
    if (!enrollment) {
      return
    }

    clear()

    startTransition(async () => {
      // A never-verified factor is a dead draft; remove it so it does not
      // accumulate and block a later attempt.
      const result = await removeMfaFactor({ factorId: enrollment.factorId })

      if (!result.ok) {
        setError(result.error)
        return
      }

      setEnrollment(null)
      setCode("")
      router.refresh()
    })
  }

  const remove = (factorId: string) => {
    clear()

    startTransition(async () => {
      const result = await removeMfaFactor({ factorId })

      if (!result.ok) {
        setError(result.error)
        return
      }

      setMessage("Authenticator removed.")
      router.refresh()
    })
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10 text-white">
      <div
        aria-hidden
        className="pointer-events-none absolute top-[62%] left-1/2 h-[520px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[#FF5C00]/25 blur-[110px]"
      />

      <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)] sm:p-10">
        <BrandLogo height={36} className="mx-auto mb-6" />

        {notice && (
          <p className="mb-6 rounded-lg border border-[#FF5C00]/30 bg-[#FF5C00]/[0.07] px-3 py-2 text-sm text-white/80">
            {notice}
          </p>
        )}

        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-6 flex size-14 items-center justify-center rounded-full border border-[#FF5C00]/40 bg-[#FF5C00]/10">
            <HugeiconsIcon
              icon={Shield01Icon}
              className="size-6 text-[#FF5C00]"
            />
          </div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Account security
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            {hasVerifiedFactor
              ? "Manage the authenticator that protects this account."
              : "Add an authenticator app to protect this account."}
          </p>
        </div>

        {(message || error) && (
          <p
            role={error ? "alert" : "status"}
            className={cn(
              "mb-6 rounded-lg border px-3 py-2 text-sm",
              error
                ? "border-red-500/30 bg-red-500/[0.06] text-red-200"
                : "border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-200"
            )}
          >
            {error ?? message}
          </p>
        )}

        {enrollment ? (
          <div className="flex flex-col gap-5">
            <p className="text-sm text-white/60">
              Scan this with your authenticator app, then enter the 6-digit code
              it shows.
            </p>

            <div className="flex justify-center">
              {/* The QR code is an SVG data URI from Supabase, not an optimizable
                  asset, so it is rendered directly. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={enrollment.qrCode}
                alt="Authenticator QR code"
                width={176}
                height={176}
                className="rounded-xl border border-white/10 bg-white p-2"
              />
            </div>

            <div className="rounded-xl border border-white/10 bg-black/20 px-3 py-2.5">
              <p className="text-xs text-white/40">
                Can&apos;t scan it? Enter this key instead.
              </p>
              <div className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono text-xs text-white/80">
                  {enrollment.secret}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(enrollment.secret)
                      setCopied(true)
                      window.setTimeout(() => setCopied(false), 2000)
                    } catch {
                      // Clipboard access can be denied; the key is on screen.
                    }
                  }}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-white/50 transition-colors hover:bg-white/5 hover:text-white"
                  aria-label="Copy the setup key"
                >
                  <HugeiconsIcon
                    icon={copied ? CheckmarkCircle02Icon : Copy01Icon}
                    className="size-3.5"
                  />
                </button>
              </div>
            </div>

            <div className="flex flex-col items-center gap-2">
              <InputOTP
                maxLength={6}
                value={code}
                onChange={setCode}
                aria-label="Six-digit authentication code"
                containerClassName="justify-center"
              >
                <InputOTPGroup className="gap-2.5">
                  {Array.from({ length: 6 }, (_, index) => (
                    <InputOTPSlot
                      key={index}
                      index={index}
                      className="size-11 rounded-lg border-l border-white/15 bg-white/[0.03] text-base text-white data-[active=true]:border-[#FF5C00] data-[active=true]:ring-[#FF5C00]/30"
                    />
                  ))}
                </InputOTPGroup>
              </InputOTP>
            </div>

            <Button
              type="button"
              disabled={isPending || code.length !== 6}
              onClick={confirmEnrollment}
              className="h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
            >
              {isPending ? "Verifying…" : "Verify and enable"}
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={cancelEnrollment}
              className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/70 hover:bg-white/5 hover:text-white"
            >
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {factors.length === 0 ? (
              <p className="text-sm text-white/60">
                No authenticator is set up. Adding one takes about a minute.
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-black/20">
                {factors.map((factor) => (
                  <li
                    key={factor.id}
                    className="flex items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <HugeiconsIcon
                        icon={TwoFactorAccessIcon}
                        className="size-4 shrink-0 text-white/45"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm text-white/85">
                          {factor.name}
                        </p>
                        <p className="text-xs text-white/40">
                          {factor.status === "verified"
                            ? "Active"
                            : "Not verified"}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => remove(factor.id)}
                      aria-label={`Remove ${factor.name}`}
                      className="flex size-8 shrink-0 items-center justify-center rounded-lg text-white/40 transition-colors hover:bg-red-500/10 hover:text-red-300 disabled:opacity-40"
                    >
                      <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <Button
              type="button"
              disabled={isPending}
              onClick={beginEnrollment}
              className="h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
            >
              {hasVerifiedFactor ? "Add another authenticator" : "Set up authenticator"}
            </Button>

            {hasVerifiedFactor && (
              <p className="text-xs text-white/40">
                Removing your only authenticator turns two-factor authentication
                off for this account. Platform operators are asked to set it up
                again before they can use the operator console.
              </p>
            )}

            <div className="mt-2 flex items-center gap-4">
              <div className="h-px flex-1 bg-white/10" />
              <Link
                href={redirectTo}
                className="text-xs text-white/40 transition-colors hover:text-white"
              >
                Back
              </Link>
              <div className="h-px flex-1 bg-white/10" />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default AccountSecurity
