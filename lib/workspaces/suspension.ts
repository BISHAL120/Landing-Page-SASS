import { getCurrentUser } from "@/lib/auth/session"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import {
  getWorkspaceAccessStateFromDb,
  listSuspendedWorkspacesFromDb,
  type SuspendedWorkspace,
  type WorkspaceAccessState,
} from "./repository"

export type { SuspendedWorkspace, WorkspaceAccessState } from "./repository"

/**
 * The access state of a workspace the caller belongs to.
 *
 * A suspended workspace is deliberately invisible to its own members: the select
 * policy on `workspaces` runs through `is_workspace_member`, which returns false
 * while suspended. That is the containment working, but it means the merchant
 * cannot be told anything by reading the row — they would just be redirected to
 * onboarding as though their workspace had never existed.
 *
 * `workspace_access_state()` is the one door through: it is SECURITY DEFINER, it
 * requires an ACTIVE membership of the workspace whose slug was asked for, and it
 * returns the status and the operator's reason and nothing else.
 */
export async function getWorkspaceAccessState(
  slug: string
): Promise<WorkspaceAccessState | null> {
  const user = await getCurrentUser()

  if (!user) {
    return null
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => getWorkspaceAccessStateFromDb(client, slug)
    )
  } catch {
    return null
  }
}

/**
 * The caller's workspaces that are suspended.
 *
 * For the workspace-agnostic entry point, which has no slug to ask about and
 * would otherwise send somebody whose only workspace was suspended to onboarding
 * with no explanation.
 */
export async function listSuspendedWorkspaces(): Promise<SuspendedWorkspace[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withControlPlaneTransaction({ userId: user.id, actor: "user" }, (client) =>
      listSuspendedWorkspacesFromDb(client)
    )
  } catch {
    // Nothing to explain, and the caller's next step (onboarding) is the same
    // either way: a failure here must not become a broken page.
    return []
  }
}
