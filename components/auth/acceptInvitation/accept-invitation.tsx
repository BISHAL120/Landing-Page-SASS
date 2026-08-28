"use client"

import { useState } from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { Store01Icon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"

const AcceptInvitation = () => {
  const [isJoining, setIsJoining] = useState(false)
  const [isDeclining, setIsDeclining] = useState(false)

  const handleJoin = () => {
    // TODO: wire up to real invitation acceptance
    setIsJoining(true)
    console.log("joining workspace")
  }

  const handleDecline = () => {
    // TODO: wire up to real invitation decline
    setIsDeclining(true)
    console.log("declining invitation")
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
            You&rsquo;re invited.
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            Alex Morgan invited you to join a workspace.
          </p>
        </div>

        {/* Workspace info box */}
        <div className="mb-6 flex items-center gap-4 rounded-xl border border-white/10 bg-white/[0.04] p-4">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-[#FF5C00]/40 bg-[#FF5C00]/10">
            <HugeiconsIcon icon={Store01Icon} className="size-5 text-[#FF5C00]" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">Sonic One Store</p>
            <p className="truncate text-xs text-white/50">sonicone.launchlayer.store</p>
          </div>
        </div>

        {/* Read-only invitation details */}
        <div className="mb-6 flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-white/[0.03]">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm text-white/50">Role</span>
            <span className="text-sm font-medium text-white">Editor</span>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm text-white/50">Email</span>
            <span className="text-sm font-medium text-white">you@example.com</span>
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <Button
            type="button"
            onClick={handleJoin}
            disabled={isJoining}
            className="h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {isJoining ? "Joining…" : "Join Workspace"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={handleDecline}
            disabled={isDeclining}
            className="h-11 w-full rounded-lg border-white/15 bg-[#1A1A1A] text-sm font-semibold text-white transition-colors hover:bg-[#242424] disabled:opacity-60"
          >
            {isDeclining ? "Declining…" : "Decline Invitation"}
          </Button>
        </div>

        <div className="mt-8 text-center text-sm">
          <Link
            href="/login"
            className="font-medium text-[#FF5C00] underline-offset-4 transition-opacity hover:opacity-80 hover:underline"
          >
            Sign in with a different account
          </Link>
        </div>
      </div>
    </div>
  )
}

export default AcceptInvitation;
