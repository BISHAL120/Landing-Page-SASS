import { getCurrentUser } from "@/lib/auth/session"
import { databaseError } from "@/lib/db/errors"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import {
  getPlanSummaryFromDb,
  getWorkspaceAllowanceFromDb,
  listPendingInvitationsFromDb,
  listWorkspaceMembersFromDb,
  type PlanSummary,
  type WorkspaceAllowance,
  type WorkspaceInvitation,
  type WorkspaceMember,
} from "./repository"

export type {
  PlanSummary,
  SubscriptionStatus,
  WorkspaceAllowance,
  WorkspaceInvitation,
  WorkspaceMember,
} from "./repository"

const DEFAULT_ALLOWANCE: WorkspaceAllowance = {
  maxWorkspaces: null,
  used: 0,
  canCreate: true,
}

/**
 * The plan a workspace is on, and the status of its subscription.
 *
 * Reads through the publicly readable catalogue tables, so the only thing RLS
 * has to permit is the member's own subscription row.
 */
export async function getPlanSummary(
  workspaceId: string
): Promise<PlanSummary | null> {
  const user = await getCurrentUser()

  if (!user) {
    return null
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getPlanSummaryFromDb(client, workspaceId)
    )
  } catch {
    return null
  }
}

/**
 * How many workspaces the signed-in account may still create.
 *
 * Self-scoped in the database (`app_current_user_id()`), so it answers only for
 * the caller. On failure it falls back to "allowed": the create function
 * re-checks server-side, and a dropped read must not tell a merchant they have
 * hit a limit they have not.
 */
export async function getWorkspaceAllowance(): Promise<WorkspaceAllowance> {
  const user = await getCurrentUser()

  if (!user) {
    return DEFAULT_ALLOWANCE
  }

  try {
    return await withControlPlaneTransaction({ userId: user.id, actor: "user" }, (client) =>
      getWorkspaceAllowanceFromDb(client)
    )
  } catch (error) {
    console.error(
      "[workspaces] could not read the creation allowance:",
      databaseError(error).message
    )

    return DEFAULT_ALLOWANCE
  }
}

/**
 * Everyone in the workspace.
 *
 * Goes through a SECURITY DEFINER function because `profiles` is readable only
 * by its owner.
 */
export async function listWorkspaceMembers(
  workspaceId: string
): Promise<WorkspaceMember[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listWorkspaceMembersFromDb(client, workspaceId)
    )
  } catch {
    return []
  }
}

/**
 * Invitations that are still outstanding.
 *
 * Accepted, revoked and expired rows are filtered out in the query: the team
 * screen is a list of who has been asked and has not yet joined, and a lapsed
 * invitation is one nobody can accept.
 *
 * The row-level policy restricts this to an ADMIN or OWNER of the workspace.
 */
export async function listPendingInvitations(
  workspaceId: string
): Promise<WorkspaceInvitation[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listPendingInvitationsFromDb(client, workspaceId, new Date())
    )
  } catch (error) {
    console.error(
      "[workspaces] could not read invitations:",
      databaseError(error).message
    )
    return []
  }
}
