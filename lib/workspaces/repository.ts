import { databaseError } from "@/lib/db/errors"
import {
  query,
  queryOne,
  rpc,
  rpcOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import { toIsoString } from "@/lib/db/values"
import type { WorkspaceRole } from "@/lib/permissions"

export type SubscriptionStatus =
  | "TRIALING"
  | "ACTIVE"
  | "PAST_DUE"
  | "SUSPENDED"
  | "CANCELLED"
  | "EXPIRED"

export type MembershipStatus = "ACTIVE" | "INVITED" | "SUSPENDED"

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
  role: WorkspaceRole
  status: MembershipStatus
  joinedAt: string
}

export type WorkspaceAllowance = {
  /** Null means unlimited. */
  maxWorkspaces: number | null
  used: number
  canCreate: boolean
}

export type WorkspaceInvitation = {
  id: string
  email: string
  role: WorkspaceRole
  expiresAt: string
  createdAt: string
}

export type WorkspaceAccessState = {
  workspaceId: string
  status: string
  suspendedReason: string | null
}

export type SuspendedWorkspace = {
  slug: string
  suspendedReason: string | null
}

const DEFAULT_ALLOWANCE: WorkspaceAllowance = {
  maxWorkspaces: null,
  used: 0,
  canCreate: true,
}

type PlanSummaryRow = {
  status: SubscriptionStatus
  current_period_end: unknown
  version: number
  key: string
  name: string
}

export async function getPlanSummaryFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<PlanSummary | null> {
  try {
    const row = await queryOne<PlanSummaryRow>(
      client,
      `select s.status::text as status, s.current_period_end,
              pv.version as version, p.key as key, p.name as name
       from public.subscriptions s
       join public.plan_versions pv on pv.id = s.plan_version_id
       join public.plans p on p.id = pv.plan_id
       where s.workspace_id = $1`,
      [workspaceId]
    )

    if (!row) {
      return null
    }

    return {
      planKey: row.key,
      planName: row.name,
      planVersion: row.version,
      status: row.status,
      currentPeriodEnd: toIsoString(row.current_period_end),
    }
  } catch {
    return null
  }
}

type AllowanceRow = {
  max_workspaces: number | null
  workspaces_used: number
  can_create: boolean
}

export async function getWorkspaceAllowanceFromDb(
  client: QueryClient
): Promise<WorkspaceAllowance> {
  try {
    const row = await rpcOne<AllowanceRow>(
      client,
      "workspace_creation_allowance",
      []
    )

    if (!row) {
      console.error(
        "[workspaces] could not read the creation allowance:",
        "no rows returned"
      )
      return DEFAULT_ALLOWANCE
    }

    return {
      maxWorkspaces: row.max_workspaces ?? null,
      used: row.workspaces_used ?? 0,
      canCreate: row.can_create === true,
    }
  } catch (error) {
    console.error(
      "[workspaces] could not read the creation allowance:",
      databaseError(error).message
    )
    return DEFAULT_ALLOWANCE
  }
}

type WorkspaceMemberRow = {
  user_id: string
  email: string
  full_name: string | null
  role: WorkspaceRole
  status: MembershipStatus
  joined_at: unknown
}

export async function listWorkspaceMembersFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<WorkspaceMember[]> {
  try {
    const rows = await rpc<WorkspaceMemberRow>(
      client,
      "list_workspace_members",
      [workspaceId]
    )

    return rows.map((row) => ({
      userId: row.user_id,
      email: row.email,
      fullName: row.full_name ?? null,
      role: row.role,
      status: row.status,
      joinedAt: toIsoString(row.joined_at),
    }))
  } catch {
    return []
  }
}

type InvitationRow = {
  id: string
  email: string
  role: WorkspaceRole
  expires_at: unknown
  created_at: unknown
}

export async function listPendingInvitationsFromDb(
  client: QueryClient,
  workspaceId: string,
  now: Date
): Promise<WorkspaceInvitation[]> {
  try {
    const rows = await query<InvitationRow>(
      client,
      `select id, email, role, expires_at, created_at
       from public.workspace_invitations
       where workspace_id = $1
         and accepted_at is null
         and revoked_at is null
         and expires_at > $2
       order by created_at desc`,
      [workspaceId, now]
    )

    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      expiresAt: toIsoString(row.expires_at),
      createdAt: toIsoString(row.created_at),
    }))
  } catch (error) {
    console.error(
      "[workspaces] could not read invitations:",
      databaseError(error).message
    )
    return []
  }
}

export type CreateWorkspaceOutcome =
  | { ok: true; slug: string }
  | {
      ok: false
      kind: "unique" | "plan_limit" | "no_plan" | "no_slug" | "error"
      message: string
    }

export async function createWorkspaceFromDb(
  client: QueryClient,
  input: {
    name: string
    slug: string
    planKey: string
    interval: "MONTHLY" | "YEARLY"
  }
): Promise<CreateWorkspaceOutcome> {
  try {
    const row = await rpcOne<{ slug: string }>(client, "create_workspace", [
      input.name,
      input.slug,
      input.planKey,
      input.interval,
    ])

    if (!row?.slug) {
      return {
        ok: false,
        kind: "no_slug",
        message: "Could not create the workspace. Try again.",
      }
    }

    return { ok: true, slug: row.slug }
  } catch (error) {
    const info = databaseError(error)

    if (info.code === "23505") {
      return { ok: false, kind: "unique", message: info.message }
    }

    if (info.code === "22023") {
      return { ok: false, kind: "plan_limit", message: info.message }
    }

    if (info.code === "P0009") {
      return { ok: false, kind: "no_plan", message: info.message }
    }

    return { ok: false, kind: "error", message: info.message }
  }
}

export async function isWorkspaceSlugAvailableFromDb(
  client: QueryClient,
  candidate: string
): Promise<boolean> {
  const available = await rpcScalar<boolean>(
    client,
    "workspace_slug_available",
    [candidate]
  )

  return available === true
}

export type InsertInvitationResult =
  | { ok: true; id: string }
  | { ok: false; code?: string; message: string }

export async function insertInvitationFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    email: string
    role: string
    tokenHash: string
    invitedBy: string
    expiresAt: Date
  }
): Promise<InsertInvitationResult> {
  try {
    const row = await queryOne<{ id: string }>(
      client,
      `insert into public.workspace_invitations (
         workspace_id, email, role, token_hash, invited_by, expires_at
       )
       values ($1, $2, $3, $4, $5, $6)
       returning id`,
      [
        input.workspaceId,
        input.email,
        input.role,
        input.tokenHash,
        input.invitedBy,
        input.expiresAt,
      ]
    )

    if (!row) {
      return { ok: false, message: "No invitation was created" }
    }

    return { ok: true, id: row.id }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export type RevokeInvitationResult =
  | { ok: true }
  | { ok: false; message: string }

export async function revokeInvitationFromDb(
  client: QueryClient,
  workspaceId: string,
  invitationId: string,
  revokedAt: Date
): Promise<RevokeInvitationResult> {
  try {
    await query(
      client,
      `update public.workspace_invitations
       set revoked_at = $3
       where id = $1 and workspace_id = $2
       returning id`,
      [invitationId, workspaceId, revokedAt]
    )

    return { ok: true }
  } catch (error) {
    return { ok: false, message: databaseError(error).message }
  }
}

type AccessStateRow = {
  workspace_id: string
  status: string
  suspended_reason: string | null
}

export async function getWorkspaceAccessStateFromDb(
  client: QueryClient,
  slug: string
): Promise<WorkspaceAccessState | null> {
  try {
    const row = await rpcOne<AccessStateRow>(client, "workspace_access_state", [
      slug,
    ])

    if (!row) {
      return null
    }

    return {
      workspaceId: row.workspace_id,
      status: row.status,
      suspendedReason: row.suspended_reason ?? null,
    }
  } catch {
    return null
  }
}

type SuspensionRow = {
  slug: string
  suspended_reason: string | null
}

export async function listSuspendedWorkspacesFromDb(
  client: QueryClient
): Promise<SuspendedWorkspace[]> {
  try {
    const rows = await rpc<SuspensionRow>(client, "workspace_suspensions", [])

    return rows.map((row) => ({
      slug: row.slug,
      suspendedReason: row.suspended_reason ?? null,
    }))
  } catch {
    return []
  }
}
