import Link from "next/link"

import AcceptInvitation from "@/components/auth/acceptInvitation/accept-invitation"
import { hashInvitationToken } from "@/lib/auth/invitation-token"
import { createNeonInvitationGateway } from "@/lib/auth/invitation-neon"
import { getCurrentUser } from "@/lib/auth/session"

const InvitationShell = ({
  heading,
  message,
  action,
}: {
  heading: string
  message: string
  action: React.ReactNode
}) => (
  <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10">
    <div
      aria-hidden
      className="pointer-events-none absolute top-[62%] left-1/2 h-[520px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[#FF5C00]/25 blur-[110px]"
    />

    <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)] sm:p-10">
      <div className="mb-8">
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
          {heading}
        </h1>
        <p className="mt-1.5 text-sm text-white/50">{message}</p>
      </div>

      {action}
    </div>
  </div>
)

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>
}) => {
  const { token } = await searchParams

  if (!token) {
    return (
      <InvitationShell
        heading="Invitation unavailable"
        message="This link is missing its invitation token."
        action={
          <Link
            href="/login"
            className="flex h-11 w-full items-center justify-center rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
          >
            Back to sign in
          </Link>
        }
      />
    )
  }

  // Accepting grants membership to the account that is signed in, so identity
  // has to be established first. Rather than bouncing through requireUser() -
  // which would drop the token - ask the user to sign in and come back.
  const user = await getCurrentUser()

  if (!user) {
    const next = `/accept-invitation?token=${encodeURIComponent(token)}`
    const signInHref = `/login?next=${encodeURIComponent(next)}`
    // The invitation has to survive account creation too, not just sign-in:
    // signUp passes this back through the verification email so a brand-new
    // user lands on the accept screen instead of dropping the token.
    const signUpHref = `/signup?next=${encodeURIComponent(next)}`

    return (
      <InvitationShell
        heading="Sign in to continue"
        message="You've been invited to a workspace. Sign in or create an account to accept it."
        action={
          <div className="flex flex-col gap-3">
            <Link
              href={signInHref}
              className="flex h-11 w-full items-center justify-center rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
            >
              Sign in
            </Link>
            <Link
              href={signUpHref}
              className="flex h-11 w-full items-center justify-center rounded-lg border border-white/15 bg-[#1A1A1A] text-sm font-semibold text-white transition-colors hover:bg-[#242424]"
            >
              Create an account
            </Link>
          </div>
        }
      />
    )
  }

  const gateway = createNeonInvitationGateway()
  const invitation = await gateway.findInvitationByTokenHash(
    hashInvitationToken(token)
  )
  const now = new Date()
  const live =
    invitation !== null &&
    invitation.acceptedAt === null &&
    invitation.revokedAt === null &&
    invitation.expiresAt.getTime() > now.getTime()
  const matchesEmail =
    invitation !== null &&
    invitation.email.trim().toLowerCase() ===
      (user.email ?? "").trim().toLowerCase()

  if (!invitation || !live || !matchesEmail) {
    return (
      <InvitationShell
        heading="Invitation unavailable"
        message="This invitation is invalid, already used, has expired, or was issued to a different email address."
        action={
          <Link
            href="/onboarding"
            className="flex h-11 w-full items-center justify-center rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
          >
            Continue
          </Link>
        }
      />
    )
  }

  return (
    <AcceptInvitation
      token={token}
      workspaceName={invitation.workspaceName}
      workspaceSlug={invitation.workspaceSlug}
      role={invitation.role}
      email={invitation.email}
      inviterName={invitation.inviterName}
    />
  )
}

export default Page
