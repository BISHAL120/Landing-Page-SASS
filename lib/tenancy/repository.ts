import { query, queryOne, type QueryClient } from "@/lib/db/query"
import { toIsoString, toIsoStringOrNull } from "@/lib/db/values"
import type { WorkspaceRole } from "@/lib/permissions"

export type MembershipStatus = "ACTIVE" | "INVITED" | "SUSPENDED"
export type StorageMode = "SHARED" | "DEDICATED"
export type WorkspaceStatus = "ACTIVE" | "SUSPENDED" | "PENDING_DELETION"

export type MembershipRecord = {
  workspaceId: string
  role: WorkspaceRole
  status: MembershipStatus
}

export type WorkspaceRecord = {
  id: string
  name: string
  slug: string
  status: WorkspaceStatus
  suspended_at: string | null
  suspended_reason: string | null
  timezone: string
  created_by: string
  created_at: string
  updated_at: string
}

export type WorkspaceWithRoleRecord = WorkspaceRecord & { role: WorkspaceRole }

type MembershipRow = {
  workspace_id: string
  role: WorkspaceRole
  status: MembershipStatus
}

/**
 * The caller's active membership of a workspace, or null.
 *
 * This is the single source of truth for "is this person in this workspace".
 * RLS enforces the same thing at the database, but a policy cannot tell us
 * *which role* somebody holds, and every permission check needs that.
 */
export async function getMembershipFromDb(
  client: QueryClient,
  workspaceId: string,
  userId: string
): Promise<MembershipRecord | null> {
  try {
    const row = await queryOne<MembershipRow>(
      client,
      `select workspace_id, role, status
       from public.workspace_memberships
       where workspace_id = $1 and user_id = $2`,
      [workspaceId, userId]
    )

    if (!row || row.status !== "ACTIVE") {
      return null
    }

    return {
      workspaceId: row.workspace_id,
      role: row.role,
      status: row.status,
    }
  } catch {
    return null
  }
}

type WorkspaceRow = {
  id: string
  name: string
  slug: string
  status: WorkspaceStatus
  suspended_at: unknown
  suspended_reason: string | null
  timezone: string
  created_by: string
  created_at: unknown
  updated_at: unknown
}

function mapWorkspaceRow(row: WorkspaceRow): WorkspaceRecord {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    suspended_at: toIsoStringOrNull(row.suspended_at),
    suspended_reason: row.suspended_reason ?? null,
    timezone: row.timezone,
    created_by: row.created_by,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  }
}

type WorkspaceWithRoleRow = WorkspaceRow & { role: WorkspaceRole }

/**
 * Every workspace the user belongs to, most recently joined first.
 *
 * The order is explicit because callers index the first entry as "the one to
 * open": without an ORDER BY, a user in two workspaces would land somewhere
 * different on each visit.
 */
export async function listWorkspacesForUserFromDb(
  client: QueryClient,
  userId: string
): Promise<WorkspaceWithRoleRecord[]> {
  const rows = await query<WorkspaceWithRoleRow>(
    client,
    `select w.id, w.name, w.slug, w.status, w.suspended_at,
            w.suspended_reason, w.timezone, w.created_by,
            w.created_at, w.updated_at, m.role
     from public.workspace_memberships m
     join public.workspaces w on w.id = m.workspace_id
     where m.user_id = $1
       and m.status = 'ACTIVE'
     order by m.created_at desc`,
    [userId]
  )

  return rows.map((row) => ({
    ...mapWorkspaceRow(row),
    role: row.role,
  }))
}

export async function getWorkspaceBySlugFromDb(
  client: QueryClient,
  slug: string
): Promise<WorkspaceRecord | null> {
  const row = await queryOne<WorkspaceRow>(
    client,
    `select id, name, slug, status, suspended_at, suspended_reason,
            timezone, created_by, created_at, updated_at
     from public.workspaces
     where slug = $1
     limit 1`,
    [slug]
  )

  return row ? mapWorkspaceRow(row) : null
}

/**
 * Resolves the trusted storage location for a workspace.
 *
 * The registry is authoritative; the mode is never inferred from anything the
 * caller passes in (invariant 1 and 8.4 in architecture.md).
 */
export async function resolveTenantModeFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<StorageMode> {
  try {
    const row = await queryOne<{ storage_mode: StorageMode }>(
      client,
      `select storage_mode
       from public.tenant_databases
       where workspace_id = $1`,
      [workspaceId]
    )

    return row?.storage_mode === "DEDICATED" ? "DEDICATED" : "SHARED"
  } catch {
    // A workspace without a registry row is a provisioning bug, not a reason to
    // guess. The shared database is the only safe default.
    return "SHARED"
  }
}
