"use server"

import { revalidatePath } from "next/cache"

import { hashInvitationToken } from "@/lib/auth/invitation-token"
import { requireUser } from "@/lib/auth/session"
import { databaseError } from "@/lib/db/errors"
import { withControlPlaneTransaction } from "@/lib/db/tenant"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import {
  createWorkspaceSchema,
  workspaceSlugSchema,
} from "@/lib/workspaces/schema"

import {
  createWorkspaceFromDb,
  insertInvitationFromDb,
  isWorkspaceSlugAvailableFromDb,
  revokeInvitationFromDb,
} from "./repository"

export type CreateWorkspaceResult =
  | { ok: true; slug: string }
  | { ok: false; error: string; field?: "name" | "slug" }

/** Postgres unique-violation. */
const UNIQUE_VIOLATION = "23505"

export type InviteResult = { ok: true } | { ok: false; error: string }

/** A workspace has one owner, so an invitation can only offer these. */
const INVITABLE_ROLES = ["ADMIN", "STAFF"] as const

const INVITATION_TTL_DAYS = 7

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "")
}

/**
 * Sends the invitation email.
 *
 * Not routed through the outbox: an order notification is a side effect of a
 * committed payment and must not fail it, whereas an invitation the merchant
 * just asked for has to succeed or be reported - so the result is returned and
 * the caller decides.
 */
async function sendInvitationEmail(input: {
  to: string
  workspaceName: string
  acceptUrl: string
  inviterEmail: string | null
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const apiKey = process.env.RESEND_API_KEY
  const sender = process.env.EMAIL_SENDER
  const senderName = process.env.EMAIL_SENDER_NAME ?? "Bikry"

  if (!apiKey || !sender) {
    return {
      ok: false,
      error: "Email is not configured on this deployment, so the invitation could not be sent.",
    }
  }

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${senderName} <${sender}>`,
        to: input.to,
        subject: `You have been invited to ${input.workspaceName}`,
        text:
          `${input.inviterEmail ?? "A workspace owner"} invited you to join ` +
          `${input.workspaceName}.\n\n` +
          `Accept the invitation:\n${input.acceptUrl}\n\n` +
          `The link expires in ${INVITATION_TTL_DAYS} days.`,
      }),
      signal: AbortSignal.timeout(15_000),
    })

    if (!response.ok) {
      const detail = await response.text()

      console.error(
        "[workspaces] the invitation email was refused:",
        detail.slice(0, 200)
      )

      return {
        ok: false,
        // The provider's words are logged, not shown: they often contain the
        // sending domain, which means nothing to the person inviting somebody.
        error: "The invitation email could not be sent. Check the address and try again.",
      }
    }

    return { ok: true }
  } catch {
    return { ok: false, error: "The invitation email could not be sent. Try again." }
  }
}

/**
 * Invites somebody into the workspace (requirement 10.3).
 *
 * Gated on `team.manage`, which OWNER and ADMIN hold. The row-level policy on
 * `workspace_invitations` enforces the same rule in the database.
 *
 * A failed send revokes the row: an invitation nobody received would otherwise
 * sit in the pending list as a dead end.
 */
export async function inviteMember(input: {
  workspaceSlug: string
  email: string
  role: string
}): Promise<InviteResult> {
  const user = await requireUser()
  const { workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "team.manage"
  )

  const email = input.email.trim().toLowerCase()

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { ok: false, error: "Enter a valid email address." }
  }

  const role = INVITABLE_ROLES.find((value) => value === input.role)

  if (!role) {
    return { ok: false, error: "Choose a role for the invitation." }
  }

  const origin = siteUrl()

  if (!origin) {
    return {
      ok: false,
      error: "This deployment has no site URL configured, so the link cannot be built.",
    }
  }

  // The token is only ever emailed; the database stores its hash.
  const token = `${crypto.randomUUID().replace(/-/g, "")}${crypto
    .randomUUID()
    .replace(/-/g, "")}`

  let invitation: Awaited<ReturnType<typeof insertInvitationFromDb>>

  try {
    invitation = await withControlPlaneTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        insertInvitationFromDb(client, {
          workspaceId: workspace.id,
          email,
          role,
          tokenHash: hashInvitationToken(token),
          invitedBy: user.id,
          expiresAt: new Date(
            Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000
          ),
        })
    )
  } catch (error) {
    console.error(
      "[workspaces] could not create the invitation:",
      databaseError(error).message
    )
    return { ok: false, error: "Could not send the invitation. Try again." }
  }

  if (!invitation.ok) {
    if (invitation.code === UNIQUE_VIOLATION) {
      return {
        ok: false,
        error: "That address already has an outstanding invitation.",
      }
    }

    console.error(
      "[workspaces] could not create the invitation:",
      invitation.message
    )

    return { ok: false, error: "Could not send the invitation. Try again." }
  }

  const sent = await sendInvitationEmail({
    to: email,
    workspaceName: workspace.name,
    acceptUrl: `${origin}/accept-invitation?token=${encodeURIComponent(token)}`,
    inviterEmail: user.email,
  })

  if (!sent.ok) {
    try {
      await withControlPlaneTransaction(
        { userId: user.id, workspaceId: workspace.id, actor: "user" },
        (client) =>
          revokeInvitationFromDb(
            client,
            workspace.id,
            invitation.id,
            new Date()
          )
      )
    } catch {
      // The invitation is unusable either way; the failed send is what the
      // caller needs to hear about.
    }

    return sent
  }

  revalidatePath(`/dashboard/${input.workspaceSlug}/team`)

  return { ok: true }
}

/** Withdraws an outstanding invitation. */
export async function revokeInvitation(input: {
  workspaceSlug: string
  invitationId: string
}): Promise<InviteResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "team.manage"
  )

  let result: Awaited<ReturnType<typeof revokeInvitationFromDb>>

  try {
    result = await withControlPlaneTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        revokeInvitationFromDb(
          client,
          workspace.id,
          input.invitationId,
          new Date()
        )
    )
  } catch (error) {
    console.error(
      "[workspaces] could not revoke the invitation:",
      databaseError(error).message
    )
    return { ok: false, error: "Could not revoke the invitation. Try again." }
  }

  if (!result.ok) {
    console.error(
      "[workspaces] could not revoke the invitation:",
      result.message
    )
    return { ok: false, error: "Could not revoke the invitation. Try again." }
  }

  revalidatePath(`/dashboard/${input.workspaceSlug}/team`)

  return { ok: true }
}

/**
 * Creates a workspace and provisions everything that hangs off it.
 *
 * The work happens inside the `create_workspace` database function, not here,
 * so the workspace, the owner membership, the subscription, the usage period
 * and the tenant registry row are all created in one transaction. A partial
 * onboarding would leave a workspace nobody can administer.
 */
export async function createWorkspace(
  input: unknown
): Promise<CreateWorkspaceResult> {
  const user = await requireUser()

  const parsed = createWorkspaceSchema.safeParse(input)

  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue?.path[0] === "slug" ? "slug" : "name"

    return {
      ok: false,
      error: issue?.message ?? "Check the details and try again.",
      field,
    }
  }

  let outcome: Awaited<ReturnType<typeof createWorkspaceFromDb>>

  try {
    outcome = await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        createWorkspaceFromDb(client, {
          name: parsed.data.name,
          slug: parsed.data.slug,
          // A paid plan becomes a trial with its first invoice; FREE is a no-op.
          planKey: parsed.data.planKey,
          interval: parsed.data.interval,
        })
    )
  } catch (error) {
    console.error(
      "[workspaces] could not create the workspace:",
      databaseError(error).message
    )
    return { ok: false, error: "Could not create the workspace. Try again." }
  }

  if (!outcome.ok) {
    if (outcome.kind === "unique") {
      return {
        ok: false,
        error: "That web address is already taken. Try another.",
        field: "slug",
      }
    }

    // The plan limit. The database writes this message for a merchant, so it is
    // passed through rather than replaced with something vaguer.
    if (outcome.kind === "plan_limit") {
      return { ok: false, error: outcome.message }
    }

    if (outcome.kind === "no_plan") {
      return {
        ok: false,
        error: "That plan is no longer available. Choose another and try again.",
      }
    }

    return { ok: false, error: "Could not create the workspace. Try again." }
  }

  // Without these, going back to either page can serve a cached render that
  // does not know about the new workspace.
  revalidatePath("/onboarding")
  revalidatePath("/dashboard")

  return { ok: true, slug: outcome.slug }
}

export type SlugAvailability =
  | "available"
  | "taken"
  | "invalid"
  | "unknown"

/**
 * Checks whether a workspace slug can be used.
 *
 * Goes through a SECURITY DEFINER function because the workspace that already
 * holds the slug is hidden from this user by RLS.
 *
 * The result is not a boolean. A schema-invalid slug used to be reported as
 * "Already taken", and a transient failure used to be reported the same way;
 * both read the same to a merchant even though only one of them is true.
 */
export async function checkSlugAvailability(
  slug: string
): Promise<SlugAvailability> {
  // The RPC is granted to authenticated only, so this is defence in depth: it
  // keeps the function's contract (an actor is always known) true even if the
  // grant is ever widened by mistake.
  const user = await requireUser()

  const candidate = slug.trim().toLowerCase()

  if (!workspaceSlugSchema.safeParse(candidate).success) {
    return "invalid"
  }

  try {
    const available = await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => isWorkspaceSlugAvailableFromDb(client, candidate)
    )

    return available ? "available" : "taken"
  } catch {
    return "unknown"
  }
}
