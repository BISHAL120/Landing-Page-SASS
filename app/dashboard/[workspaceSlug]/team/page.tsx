import { TeamManager } from "@/components/team/team-manager"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { listPendingInvitations, listWorkspaceMembers } from "@/lib/workspaces/queries"

/**
 * Who is in the workspace (requirement 10.3).
 *
 * Gated on `team.manage`, which OWNER and ADMIN hold; the row-level policies on
 * `workspace_memberships` and `workspace_invitations` enforce the same rule.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>
}) => {
  const { workspaceSlug } = await params

  const { workspace } = await requireWorkspaceBySlug(workspaceSlug, "team.manage")

  const [members, invitations] = await Promise.all([
    listWorkspaceMembers(workspace.id),
    listPendingInvitations(workspace.id),
  ])

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
          Team
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-white/50">
          Invite the people who help run this workspace and choose what each of
          them can do.
        </p>
      </div>

      <TeamManager
        workspaceSlug={workspaceSlug}
        members={members}
        invitations={invitations}
      />
    </div>
  )
}

export default Page
