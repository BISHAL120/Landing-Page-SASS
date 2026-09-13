import { createClient } from "@/lib/supabase/server"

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

export type WorkspaceAccessState = {
  workspaceId: string
  status: string
  suspendedReason: string | null
}

export async function getWorkspaceAccessState(
  slug: string
): Promise<WorkspaceAccessState | null> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("workspace_access_state", {
    p_slug: slug,
  })

  const row = data?.[0]

  if (error || !row) {
    return null
  }

  return {
    workspaceId: row.workspace_id,
    status: row.status,
    suspendedReason: row.suspended_reason ?? null,
  }
}

export type SuspendedWorkspace = {
  slug: string
  suspendedReason: string | null
}

/**
 * The caller's workspaces that are suspended.
 *
 * For the workspace-agnostic entry point, which has no slug to ask about and
 * would otherwise send somebody whose only workspace was suspended to onboarding
 * with no explanation.
 */
export async function listSuspendedWorkspaces(): Promise<SuspendedWorkspace[]> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("workspace_suspensions")

  if (error || !data) {
    // Nothing to explain, and the caller's next step (onboarding) is the same
    // either way: a failure here must not become a broken page.
    return []
  }

  return data.map((row) => ({
    slug: row.slug,
    suspendedReason: row.suspended_reason ?? null,
  }))
}
