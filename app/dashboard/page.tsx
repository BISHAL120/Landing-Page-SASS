import { redirect } from "next/navigation"

import { requireUser } from "@/lib/auth/session"
import { listWorkspacesForUser } from "@/lib/tenancy/router"

/**
 * Workspace-agnostic dashboard entry point.
 *
 * Receives people from anywhere that does not know which workspace they meant
 * - a post-login redirect, a bookmark, a stale link.
 */
const Page = async () => {
  const user = await requireUser()
  const workspaces = await listWorkspacesForUser(user.id)

  if (workspaces.length === 0) {
    redirect("/onboarding")
  }

  redirect(`/dashboard/${workspaces[0].slug}`)
}

export default Page
