import Link from "next/link"
import { redirect } from "next/navigation"

import { Button } from "@/components/ui/button"
import { signOut } from "@/lib/auth/actions"
import { requireUser } from "@/lib/auth/session"
import { getWorkspaceAccessState } from "@/lib/workspaces/suspension"

/**
 * What a merchant sees when an operator has suspended their workspace.
 *
 * A suspended workspace is invisible to its own members, so without this page the
 * merchant would be redirected to onboarding — which reads as "your workspace is
 * gone" rather than "an operator has paused it". The reason an operator recorded
 * is shown here, because a suspension nobody can explain is indistinguishable
 * from a bug.
 */
const Page = async ({ params }: { params: Promise<{ slug: string }> }) => {
  const { slug } = await params

  await requireUser()

  const state = await getWorkspaceAccessState(slug)

  if (!state) {
    // Not their workspace, or it does not exist. Same answer either way.
    redirect("/onboarding")
  }

  if (state.status !== "SUSPENDED") {
    // Reactivated while they were looking at this page.
    redirect(`/dashboard/${slug}`)
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-6 text-white">
      <div className="w-full max-w-lg rounded-2xl border border-amber-500/30 bg-amber-500/[0.06] p-6">
        <h1 className="font-heading text-xl font-semibold tracking-tight">
          This workspace is suspended
        </h1>

        <p className="mt-3 text-sm leading-relaxed text-white/70">
          An operator has paused access to this workspace and its storefronts.
          Nothing has been deleted.
        </p>

        <div className="mt-4 rounded-xl border border-white/10 bg-black/20 px-4 py-3">
          <p className="text-xs font-medium tracking-wide text-white/40 uppercase">
            Reason given
          </p>
          <p className="mt-1 text-sm text-white/85">
            {state.suspendedReason ?? "No reason recorded."}
          </p>
        </div>

        <p className="mt-4 text-sm text-white/50">
          If you think this is a mistake, reply to any email from us or{" "}
          <Link
            href="/support"
            className="text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            contact support
          </Link>
          . You can also create a separate workspace, which is unaffected.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          <form action={signOut}>
            <Button
              type="submit"
              variant="outline"
              className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
            >
              Sign out
            </Button>
          </form>

          <Button
            asChild
            variant="outline"
            className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
          >
            <Link href="/onboarding">Create another workspace</Link>
          </Button>
        </div>
      </div>
    </div>
  )
}

export default Page
