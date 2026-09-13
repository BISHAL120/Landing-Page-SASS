import { redirect } from "next/navigation"

import CreateWorkspace from "@/components/onboarding/create-workspace"
import { requireUser } from "@/lib/auth/session"
import { listWorkspacesForUser } from "@/lib/tenancy/router"
import { getWorkspaceAllowance } from "@/lib/workspaces/queries"

/**
 * Onboarding entry point.
 *
 * A user with no workspace is asked to create one. A user who already has one
 * is sent to it, so a stale bookmark or a post-login redirect never drops them
 * into a second-workspace form by accident; `?new=1` is the deliberate path.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ new?: string }>
}) => {
  const user = await requireUser()
  const { new: forceNew } = await searchParams

  const [workspaces, allowance] = await Promise.all([
    listWorkspacesForUser(user.id),
    getWorkspaceAllowance(),
  ])

  if (workspaces.length > 0 && forceNew !== "1") {
    redirect(`/dashboard/${workspaces[0].slug}`)
  }

  return (
    <CreateWorkspace
      workspaceCount={workspaces.length}
      canCreate={allowance.canCreate}
      maxWorkspaces={allowance.maxWorkspaces}
      upgradeSlug={workspaces[0]?.slug ?? null}
    />
  )
}

export default Page
