import { databaseError } from "@/lib/db/errors"
import { query, queryOne, type QueryClient } from "@/lib/db/query"
import { withServiceTransaction } from "@/lib/db/tenant"

import { highestInvitationRole } from "./action-core"
import type { InvitationGateway, InvitationRecord } from "./action-core"

/**
 * Phase C3 invitation gateway on the Neon data layer.
 *
 * The invitation rows and workspace memberships live in the control-plane
 * database; `workspace_memberships.user_id` references `profiles(id)` (which
 * itself references `auth_users(id)`), so an own-auth account created by the
 * registration flow already has the profile row the membership needs.
 *
 * The old `accept_invitation` / `get_invitation` RPCs read identity from a
 * Supabase JWT, which this application no longer issues. This gateway runs as
 * the service actor and applies the invitation/email checks in application code
 * (`lib/auth/action-core.ts`), with the authenticated identity always supplied
 * by the caller from the own-auth session.
 */

function logFailure(operation: string, code: string | undefined): void {
  // Codes only: provider messages can echo row values.
  console.error(`[auth] invitation ${operation} failed (${code ?? "unknown"})`)
}

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value))
}

function toNullableDate(value: unknown): Date | null {
  if (value === null || value === undefined) {
    return null
  }

  return toDate(value)
}

type InvitationLookupRow = {
  id: string
  workspace_id: string
  workspace_name: string
  workspace_slug: string
  role: string
  email: string
  inviter_name: string | null
  expires_at: unknown
  accepted_at: unknown
  revoked_at: unknown
}

export async function findInvitationByTokenHashFromDb(
  client: QueryClient,
  tokenHash: string
): Promise<InvitationRecord | null> {
  const row = await queryOne<InvitationLookupRow>(
    client,
    `select i.id, i.workspace_id, w.name as workspace_name,
            w.slug as workspace_slug, i.role::text as role, i.email,
            p.full_name as inviter_name,
            i.expires_at, i.accepted_at, i.revoked_at
     from public.workspace_invitations i
     join public.workspaces w on w.id = i.workspace_id
     left join public.profiles p on p.id = i.invited_by
     where i.token_hash = $1`,
    [tokenHash]
  )

  if (!row) {
    return null
  }

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    workspaceSlug: row.workspace_slug,
    role: row.role,
    email: row.email,
    inviterName: row.inviter_name ?? null,
    expiresAt: toDate(row.expires_at),
    acceptedAt: toNullableDate(row.accepted_at),
    revokedAt: toNullableDate(row.revoked_at),
  }
}

export type AcceptInvitationDbResult =
  | { ok: true; workspaceId: string }
  | { ok: false; reason: "invalid" }

/**
 * Claims the invitation and writes the membership in one transaction.
 *
 * Something other than an expected SQL error (including an unexpected failure
 * while reading or writing the membership) propagates so the surrounding
 * transaction rolls back, which leaves the invitation unclaimed.
 */
export async function acceptInvitationFromDb(
  client: QueryClient,
  input: {
    invitationId: string
    workspaceId: string
    userId: string
    role: string
    now: Date
  }
): Promise<AcceptInvitationDbResult> {
  const nowIso = input.now.toISOString()

  // Claim the invitation first so a concurrent accept cannot both proceed.
  const claimed = await queryOne<{ id: string }>(
    client,
    `update public.workspace_invitations
     set accepted_at = $2
     where id = $1
       and accepted_at is null
       and revoked_at is null
       and expires_at > $2
     returning id`,
    [input.invitationId, nowIso]
  )

  if (!claimed) {
    return { ok: false, reason: "invalid" }
  }

  const existing = await queryOne<{ role: string }>(
    client,
    `select role::text as role
     from public.workspace_memberships
     where workspace_id = $1 and user_id = $2`,
    [input.workspaceId, input.userId]
  )

  const role = highestInvitationRole(existing?.role ?? null, input.role)

  await query(
    client,
    `insert into public.workspace_memberships (
       workspace_id, user_id, role, status
     )
     values ($1, $2, $3, 'ACTIVE')
     on conflict (workspace_id, user_id) do update
       set role = excluded.role,
           status = 'ACTIVE'`,
    [input.workspaceId, input.userId, role]
  )

  return { ok: true, workspaceId: input.workspaceId }
}

export type DeclineInvitationDbResult =
  | { ok: true }
  | { ok: false; reason: "invalid" }

export async function declineInvitationFromDb(
  client: QueryClient,
  input: { invitationId: string; now: Date }
): Promise<DeclineInvitationDbResult> {
  const row = await queryOne<{ id: string }>(
    client,
    `update public.workspace_invitations
     set revoked_at = $2
     where id = $1
       and accepted_at is null
       and revoked_at is null
     returning id`,
    [input.invitationId, input.now.toISOString()]
  )

  return row ? { ok: true } : { ok: false, reason: "invalid" }
}

export function createNeonInvitationGateway(): InvitationGateway {
  return {
    async findInvitationByTokenHash(tokenHash) {
      try {
        return await withServiceTransaction((client) =>
          findInvitationByTokenHashFromDb(client, tokenHash)
        )
      } catch (error) {
        logFailure("lookup", databaseError(error).code)
        return null
      }
    },

    async acceptInvitation(input) {
      try {
        return await withServiceTransaction((client) =>
          acceptInvitationFromDb(client, input)
        )
      } catch (error) {
        logFailure("accept", databaseError(error).code)
        return { ok: false, reason: "error" }
      }
    },

    async declineInvitation(input) {
      try {
        return await withServiceTransaction((client) =>
          declineInvitationFromDb(client, input)
        )
      } catch (error) {
        logFailure("decline", databaseError(error).code)
        return { ok: false, reason: "error" }
      }
    },
  }
}
