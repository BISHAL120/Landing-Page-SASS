"use server"

import { revalidatePath } from "next/cache"

import { requireUser } from "@/lib/auth/session"
import { createClient } from "@/lib/supabase/server"
import {
  createWorkspaceSchema,
  workspaceSlugSchema,
} from "@/lib/workspaces/schema"

export type CreateWorkspaceResult =
  | { ok: true; slug: string }
  | { ok: false; error: string; field?: "name" | "slug" }

/** Postgres unique-violation. */
const UNIQUE_VIOLATION = "23505"

/** The plan-limit refusal raised by `create_workspace`. */
const PLAN_LIMIT = "22023"

/**
 * The chosen plan is not published.
 *
 * Reachable without a bug: a plan can be retired from the operator panel between
 * the pricing page rendering and the form being submitted.
 */
const NO_PLAN = "P0009"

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
  await requireUser()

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

  const supabase = await createClient()

  const { data, error } = await supabase.rpc("create_workspace", {
    workspace_name: parsed.data.name,
    workspace_slug: parsed.data.slug,
    // A paid plan becomes a trial with its first invoice; FREE is a no-op.
    target_plan_key: parsed.data.planKey,
    target_interval: parsed.data.interval,
  })

  if (error) {
    if (error.code === UNIQUE_VIOLATION) {
      return {
        ok: false,
        error: "That web address is already taken. Try another.",
        field: "slug",
      }
    }

    // The plan limit. The database writes this message for a merchant, so it is
    // passed through rather than replaced with something vaguer.
    if (error.code === PLAN_LIMIT) {
      return { ok: false, error: error.message }
    }

    if (error.code === NO_PLAN) {
      return {
        ok: false,
        error: "That plan is no longer available. Choose another and try again.",
      }
    }

    return { ok: false, error: "Could not create the workspace. Try again." }
  }

  if (!data?.slug) {
    return { ok: false, error: "Could not create the workspace. Try again." }
  }

  // Without these, going back to either page can serve a cached render that
  // does not know about the new workspace.
  revalidatePath("/onboarding")
  revalidatePath("/dashboard")

  return { ok: true, slug: data.slug }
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
  await requireUser()

  const candidate = slug.trim().toLowerCase()

  if (!workspaceSlugSchema.safeParse(candidate).success) {
    return "invalid"
  }

  const supabase = await createClient()

  const { data, error } = await supabase.rpc("workspace_slug_available", {
    candidate_slug: candidate,
  })

  if (error) {
    return "unknown"
  }

  return data === true ? "available" : "taken"
}
