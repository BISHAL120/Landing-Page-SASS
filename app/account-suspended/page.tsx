import Link from "next/link"

import { Button } from "@/components/ui/button"
import { signOut } from "@/lib/auth/actions"
import { getCurrentUser, isProfileSuspended } from "@/lib/auth/session"

/**
 * What a suspended account sees.
 *
 * `requireUser` sends them here, so this page must not call it: that would be a
 * redirect loop. It reads the session directly and does its own check.
 *
 * Deliberately no workspace data: the account has none while suspended, and the
 * point of the screen is to explain why the product is suddenly empty.
 */
const Page = async () => {
  const user = await getCurrentUser()

  if (!user) {
    return (
      <Shell>
        <h1 className="font-heading text-xl font-semibold tracking-tight">
          You are signed out
        </h1>
        <p className="mt-3 text-sm text-white/60">
          Sign in to see the state of your account.
        </p>
        <div className="mt-6">
          <Button
            asChild
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A]"
          >
            <Link href="/login">Sign in</Link>
          </Button>
        </div>
      </Shell>
    )
  }

  const suspended = await isProfileSuspended(user.id)

  if (!suspended) {
    return (
      <Shell>
        <h1 className="font-heading text-xl font-semibold tracking-tight">
          Your account is active
        </h1>
        <p className="mt-3 text-sm text-white/60">
          Nothing is blocking it. Open your dashboard to carry on.
        </p>
        <div className="mt-6">
          <Button
            asChild
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A]"
          >
            <Link href="/dashboard">Go to the dashboard</Link>
          </Button>
        </div>
      </Shell>
    )
  }

  return (
    <Shell>
      <h1 className="font-heading text-xl font-semibold tracking-tight">
        This account is suspended
      </h1>

      <p className="mt-3 text-sm leading-relaxed text-white/70">
        An operator has paused this account, so it cannot reach any workspace it
        belongs to. Nothing has been deleted, and the workspaces themselves are
        still there.
      </p>

      <p className="mt-4 text-sm text-white/50">
        If you think this is a mistake, reply to any email from us or{" "}
        <Link
          href="/support"
          className="text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          contact support
        </Link>
        .
      </p>

      <div className="mt-6">
        <form action={signOut}>
          <Button
            type="submit"
            variant="outline"
            className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
          >
            Sign out
          </Button>
        </form>
      </div>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-6 text-white">
      <div className="w-full max-w-lg rounded-2xl border border-amber-500/30 bg-amber-500/[0.06] p-6">
        {children}
      </div>
    </div>
  )
}

export default Page
