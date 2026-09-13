import Link from "next/link"
import { redirect } from "next/navigation"

import { requireUser } from "@/lib/auth/session"
import { listWorkspacesForUser } from "@/lib/tenancy/router"
import { listSuspendedWorkspaces } from "@/lib/workspaces/suspension"

/**
 * Workspace-agnostic dashboard entry point.
 *
 * Receives people from anywhere that does not know which workspace they meant
 * - a post-login redirect, a bookmark, a stale link.
 *
 * A suspended workspace is invisible to its members, so `listWorkspacesForUser`
 * cannot see it. Without the check below, a merchant whose only workspace was
 * suspended would land on onboarding as though they had never created one, and
 * the obvious next step there — create a workspace — would leave them with two.
 */
const Page = async () => {
  const user = await requireUser()

  const [workspaces, suspended] = await Promise.all([
    listWorkspacesForUser(user.id),
    listSuspendedWorkspaces(),
  ])

  if (workspaces.length > 0) {
    redirect(`/dashboard/${workspaces[0].slug}`)
  }

  if (suspended.length === 1) {
    redirect(`/workspace-suspended/${suspended[0].slug}`)
  }

  if (suspended.length > 1) {
    return (
      <div className="mx-auto flex min-h-svh max-w-2xl flex-col justify-center gap-6 bg-[#0a0a0a] px-6 text-white">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Your workspaces are suspended
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-white/60">
            An operator has paused access to these workspaces. Nothing has been
            deleted.
          </p>
        </div>

        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-amber-500/30 bg-amber-500/[0.06]">
          {suspended.map((workspace) => (
            <li key={workspace.slug} className="px-4 py-3">
              <Link
                href={`/workspace-suspended/${workspace.slug}`}
                className="font-mono text-sm text-white/85 transition-colors hover:text-[#FF5C00]"
              >
                {workspace.slug}
              </Link>
              <p className="mt-1 text-xs text-white/50">
                {workspace.suspendedReason ?? "No reason recorded."}
              </p>
            </li>
          ))}
        </ul>

        <p className="text-sm text-white/50">
          If you think this is a mistake, reply to any email from us or{" "}
          <Link
            href="/support"
            className="text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            contact support
          </Link>
          .
        </p>
      </div>
    )
  }

  redirect("/onboarding")
}

export default Page
