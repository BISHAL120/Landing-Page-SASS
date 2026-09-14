"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import { Store01Icon } from "@hugeicons/core-free-icons"

import { BrandLogo } from "@/components/brand"
import { Button } from "@/components/ui/button"
import { acceptInvitation, declineInvitation } from "@/lib/auth/actions"

export type InvitationDetails = {
  token: string
  workspaceName: string
  workspaceSlug: string
  role: string
  email: string
  inviterName: string | null
}

const ROLE_LABELS: Record<string, string> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  STAFF: "Staff",
}

const AcceptInvitation = ({
  token,
  workspaceName,
  workspaceSlug,
  role,
  email,
  inviterName,
}: InvitationDetails) => {
  const router = useRouter()
  const [isJoining, setIsJoining] = useState(false)
  const [isDeclining, setIsDeclining] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)

  const isBusy = isJoining || isDeclining

  const handleJoin = async () => {
    setIsJoining(true)
    setServerError(null)

    const result = await acceptInvitation(token)

    if (!result.ok) {
      setServerError(result.error)
      setIsJoining(false)
      return
    }

    router.push("/onboarding")
  }

  const handleDecline = async () => {
    setIsDeclining(true)
    setServerError(null)

    const result = await declineInvitation(token)

    if (!result.ok) {
      setServerError(result.error)
      setIsDeclining(false)
      return
    }

    // The user is signed in to reach this action, so sending them back to the
    // login screen would be a confusing dead end. /dashboard re-resolves to the
    // right place for them.
    router.push("/dashboard")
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
            You&rsquo;re invited.
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            {inviterName
              ? `${inviterName} invited you to join a workspace.`
              : "You have been invited to join a workspace."}
          </p>
        </div>

        {/* Workspace info box */}
        <div className="mb-6 flex items-center gap-4 rounded-xl border border-white/10 bg-white/[0.04] p-4">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-[#FF5C00]/40 bg-[#FF5C00]/10">
            <HugeiconsIcon
              icon={Store01Icon}
              className="size-5 text-[#FF5C00]"
            />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">
              {workspaceName}
            </p>
            <p className="truncate text-xs text-white/50">{workspaceSlug}</p>
          </div>
        </div>

        {/* Read-only invitation details */}
        <div className="mb-6 flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-white/[0.03]">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm text-white/50">Role</span>
            <span className="text-sm font-medium text-white">
              {ROLE_LABELS[role] ?? role}
            </span>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm text-white/50">Email</span>
            <span className="truncate text-sm font-medium text-white">
              {email}
            </span>
          </div>
        </div>

        {serverError && (
          <p role="alert" className="mb-4 text-sm text-red-400">
            {serverError}
          </p>
        )}

        <div className="flex flex-col gap-3">
          <Button
            type="button"
            onClick={handleJoin}
            disabled={isBusy}
            className="h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {isJoining ? "Joining…" : "Join Workspace"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={handleDecline}
            disabled={isBusy}
            className="h-11 w-full rounded-lg border-white/15 bg-[#1A1A1A] text-sm font-semibold text-white transition-colors hover:bg-[#242424] disabled:opacity-60"
          >
            {isDeclining ? "Declining…" : "Decline Invitation"}
          </Button>
        </div>

        <div className="mt-8 text-center text-sm">
          <Link
            href="/login"
            className="font-medium text-[#FF5C00] underline-offset-4 transition-opacity hover:underline hover:opacity-80"
          >
            Sign in with a different account
          </Link>
        </div>
      </div>
    </div>
  )
}

export default AcceptInvitation
