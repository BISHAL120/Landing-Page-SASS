import { redirect } from "next/navigation"

import { requireUser, type SessionUser } from "@/lib/auth/session"
import {
  hasPermission,
  type Permission,
  type WorkspaceRole,
} from "@/lib/permissions"
import { createClient } from "@/lib/supabase/server"
import type { Database } from "@/lib/supabase/types"
import { getWorkspaceAccessState } from "@/lib/workspaces/suspension"

export type Workspace = Database["public"]["Tables"]["workspaces"]["Row"]

export type Membership = {
  workspaceId: string
  role: WorkspaceRole
  status: "ACTIVE" | "INVITED" | "SUSPENDED"
}

export type WorkspaceWithRole = Workspace & { role: WorkspaceRole }

export type StorageMode = "SHARED" | "DEDICATED"

/**
 * Raised when a workspace lives in its own database.
 *
 * Dedicated provisioning arrives in a later phase. Failing loudly is the point:
 * silently falling back to the shared database for a dedicated tenant would
 * read the wrong data and, worse, write to it.
 */
export class DedicatedTenantNotSupportedError extends Error {
  constructor(workspaceId: string) {
    super(
      `Workspace ${workspaceId} is provisioned on dedicated storage, which is not implemented yet.`
    )
    this.name = "DedicatedTenantNotSupportedError"
  }
}

export class NotAMemberError extends Error {
  constructor(workspaceId: string) {
    super(`Not a member of workspace ${workspaceId}`)
    this.name = "NotAMemberError"
  }
}

export class PermissionDeniedError extends Error {
  constructor(permission: Permission) {
    super(`Missing permission: ${permission}`)
    this.name = "PermissionDeniedError"
  }
}

/**
 * The caller's active membership of a workspace, or null.
 *
 * This is the single source of truth for "is this person in this workspace".
 * RLS enforces the same thing at the database, but a policy cannot tell us
 * *which role* somebody holds, and every permission check needs that.
 */
export async function getMembership(
  workspaceId: string,
  userId?: string
): Promise<Membership | null> {
  const supabase = await createClient()

  let actorId = userId

  if (!actorId) {
    const { data } = await supabase.auth.getClaims()
    actorId = data?.claims?.sub

    if (!actorId) {
      return null
    }
  }

  const { data, error } = await supabase
    .from("workspace_memberships")
    .select("workspace_id, role, status")
    .eq("workspace_id", workspaceId)
    .eq("user_id", actorId)
    .maybeSingle()

  if (error || !data || data.status !== "ACTIVE") {
    return null
  }

  return {
    workspaceId: data.workspace_id,
    role: data.role,
    status: data.status,
  }
}

/**
 * Every workspace the user belongs to, most recently joined first.
 *
 * The order is explicit because callers index the first entry as "the one to
 * open": without an ORDER BY, PostgREST returns rows in whatever order the
 * planner chose, so a user in two workspaces would land somewhere different on
 * each visit.
 */
export async function listWorkspacesForUser(
  userId: string
): Promise<WorkspaceWithRole[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("workspace_memberships")
    .select("role, status, workspaces(*)")
    .eq("user_id", userId)
    .eq("status", "ACTIVE")
    .order("created_at", { ascending: false })

  if (error) {
    // Thrown rather than collapsed to an empty list: "you have no workspaces"
    // is a real state that sends people to onboarding to create another one, so
    // a transient failure must not be able to imitate it.
    throw new Error("Could not load your workspaces. Please try again.")
  }

  if (!data) {
    return []
  }

  return data.flatMap((row) => {
    const workspace = row.workspaces

    if (!workspace) {
      return []
    }

    return [{ ...workspace, role: row.role }]
  })
}

export async function getWorkspaceBySlug(
  slug: string
): Promise<Workspace | null> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("workspaces")
    .select(
      "id, name, slug, status, suspended_at, suspended_reason, timezone, created_by, created_at, updated_at"
    )
    .eq("slug", slug.trim().toLowerCase())
    .maybeSingle()

  if (error) {
    throw new Error("Could not load this workspace. Please try again.")
  }

  return data
}

export type TenantContext = {
  workspaceId: string
  storageMode: StorageMode
  membership: Membership
}

/**
 * Resolves the trusted storage location for a workspace.
 *
 * The registry is authoritative; the mode is never inferred from anything the
 * caller passes in (invariant 1 and 8.4 in architecture.md).
 */
export async function resolveTenant(workspaceId: string): Promise<StorageMode> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("tenant_databases")
    .select("storage_mode")
    .eq("workspace_id", workspaceId)
    .maybeSingle()

  if (error || !data) {
    // A workspace without a registry row is a provisioning bug, not a reason to
    // guess. The shared database is the only safe default.
    return "SHARED"
  }

  return data.storage_mode
}

/**
 * Runs `operation` inside a verified tenant context.
 *
 * Callers pass a workspace id they already resolved; this function confirms the
 * caller is actually a member before any repository work happens, so a
 * tampered id fails here rather than at the data layer.
 */
export async function withTenant<T>(
  workspaceId: string,
  operation: (context: TenantContext) => Promise<T>,
  options: { userId?: string; permission?: Permission } = {}
): Promise<T> {
  const membership = await getMembership(workspaceId, options.userId)

  if (!membership) {
    throw new NotAMemberError(workspaceId)
  }

  if (
    options.permission &&
    !hasPermission(membership.role, options.permission)
  ) {
    throw new PermissionDeniedError(options.permission)
  }

  const storageMode = await resolveTenant(workspaceId)

  if (storageMode === "DEDICATED") {
    throw new DedicatedTenantNotSupportedError(workspaceId)
  }

  return operation({ workspaceId, storageMode, membership })
}

/**
 * Redirect-based authorization for pages and server actions.
 *
 * Returns the membership so callers never re-query it, and never have to trust
 * a role passed in from the client.
 */
export async function requireWorkspaceAccess(
  workspaceId: string,
  permission?: Permission
): Promise<{ user: SessionUser; membership: Membership }> {
  const user = await requireUser("/dashboard")
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    redirect("/onboarding")
  }

  if (permission && !hasPermission(membership.role, permission)) {
    redirect("/dashboard")
  }

  return { user, membership }
}

/**
 * The same gate, for a workspace addressed by its URL slug.
 */
export async function requireWorkspaceBySlug(
  slug: string,
  permission?: Permission
): Promise<{
  user: SessionUser
  membership: Membership
  workspace: Workspace
}> {
  const user = await requireUser(`/dashboard/${slug}`)
  const workspace = await getWorkspaceBySlug(slug)

  if (!workspace) {
    // A suspended workspace is invisible to its own members: that is the
    // containment clause in is_workspace_member doing its job. So the row cannot
    // explain itself, and the merchant would be sent to onboarding as though the
    // workspace had never existed. Ask the one door that requires only
    // membership, and say what happened.
    const state = await getWorkspaceAccessState(slug)

    if (state?.status === "SUSPENDED") {
      redirect(`/workspace-suspended/${slug}`)
    }

    redirect("/onboarding")
  }

  const membership = await getMembership(workspace.id, user.id)

  if (!membership) {
    redirect("/onboarding")
  }

  if (permission && !hasPermission(membership.role, permission)) {
    redirect(`/dashboard/${workspace.slug}`)
  }

  return { user, membership, workspace }
}
