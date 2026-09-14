import { createClient } from "@/lib/supabase/server"
import type { Database } from "@/lib/supabase/types"

export type SubscriptionStatus =
  Database["public"]["Enums"]["subscription_status"]

export type PlanSummary = {
  planKey: string
  planName: string
  planVersion: number
  status: SubscriptionStatus
  currentPeriodEnd: string
}

export type WorkspaceMember = {
  userId: string
  email: string
  fullName: string | null
  role: Database["public"]["Enums"]["workspace_role"]
  status: Database["public"]["Enums"]["membership_status"]
  joinedAt: string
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
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("subscriptions")
    .select(
      "status, current_period_end, plan_versions(version, plans(key, name))"
    )
    .eq("workspace_id", workspaceId)
    .maybeSingle()

  if (error || !data?.plan_versions) {
    return null
  }

  const { plans, version } = data.plan_versions

  if (!plans) {
    return null
  }

  return {
    planKey: plans.key,
    planName: plans.name,
    planVersion: version,
    status: data.status,
    currentPeriodEnd: data.current_period_end,
  }
}

export type WorkspaceAllowance = {
  /** Null means unlimited. */
  maxWorkspaces: number | null
  used: number
  canCreate: boolean
}

/**
 * How many workspaces the signed-in account may still create.
 *
 * Self-scoped in the database (`auth.uid()`), so it answers only for the caller.
 * On failure it falls back to "allowed": the create function re-checks
 * server-side, and a dropped read must not tell a merchant they have hit a limit
 * they have not.
 */
export async function getWorkspaceAllowance(): Promise<WorkspaceAllowance> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("workspace_creation_allowance")
  const row = data?.[0]

  if (error || !row) {
    console.error(
      "[workspaces] could not read the creation allowance:",
      error?.message ?? "no rows returned"
    )

    return { maxWorkspaces: null, used: 0, canCreate: true }
  }

  return {
    maxWorkspaces: row.max_workspaces,
    used: row.workspaces_used,
    canCreate: row.can_create === true,
  }
}

/**
 * Everyone in the workspace.
 *
 * Goes through a SECURITY DEFINER function because `profiles` is readable only
 * by its owner; see migration 20260911000005.
 */
export async function listWorkspaceMembers(
  workspaceId: string
): Promise<WorkspaceMember[]> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("list_workspace_members", {
    target_workspace_id: workspaceId,
  })

  if (error || !data) {
    return []
  }

  return data.map((row) => ({
    userId: row.user_id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    status: row.status,
    joinedAt: row.joined_at,
  }))
}

export type WorkspaceInvitation = {
  id: string
  email: string
  role: Database["public"]["Enums"]["workspace_role"]
  expiresAt: string
  createdAt: string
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
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("workspace_invitations")
    .select("id, email, role, expires_at, created_at")
    .eq("workspace_id", workspaceId)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })

  if (error) {
    console.error("[workspaces] could not read invitations:", error.message)
    return []
  }

  return (data ?? []).map((row) => ({
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  }))
}
