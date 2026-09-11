"use server"

import { revalidateTag } from "next/cache"

import { requireUser } from "@/lib/auth/session"
import { hasPermission } from "@/lib/permissions"
import { validateDocument, type ValidationIssue } from "@/lib/sections/validate"
import { STOREFRONT_CACHE_TAG } from "@/lib/storefront/resolve"
import { createClient } from "@/lib/supabase/server"
import { getMembership } from "@/lib/tenancy/router"

import { pageDocumentSchema } from "./schema"

/**
 * Page writes.
 *
 * Two layers of checking, on purpose:
 *
 * - The database validates structure, authorization and the draft revision. It
 *   cannot validate against the section registry, because the registry is
 *   compiled TypeScript the database cannot see.
 * - These actions do the registry-aware validation, and they are what decides
 *   whether something is publishable.
 *
 * The storefront does not trust either: it resolves every section through the
 * registry at render time and skips what it cannot resolve. That is the property
 * that makes a bad document survivable rather than dangerous.
 */

const CONFLICT = "P0011"

export type DraftSaveResult =
  | {
      ok: true
      revision: number
      issues: ValidationIssue[]
      publishable: boolean
    }
  | { ok: false; error: string; currentRevision?: number }

export type PublishResult =
  | { ok: true; publicationId: string; sequence: number }
  | { ok: false; error: string; issues?: ValidationIssue[] }

export type PageActionResult = { ok: true } | { ok: false; error: string }

/**
 * Pulls the current revision out of a conflict message.
 *
 * `save_page_draft` reports the revision it saw, which is exactly what the
 * editor needs to tell the merchant how far behind they are.
 */
function parseCurrentRevision(message: string | undefined): number | undefined {
  const match = message?.match(/current (\d+)/)

  return match ? Number(match[1]) : undefined
}

/**
 * Saves the draft.
 *
 * Returns the validation issues alongside success rather than failing on them:
 * a draft that is not yet publishable is a normal state, and the merchant needs
 * to see what is outstanding without being blocked from saving.
 */
export async function savePageDraft(
  workspaceId: string,
  storeId: string,
  document: unknown,
  expectedRevision: number
): Promise<DraftSaveResult> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "page.edit")) {
    return {
      ok: false,
      error: "You do not have permission to edit this page.",
    }
  }

  const parsed = pageDocumentSchema.safeParse(document)

  if (!parsed.success) {
    const issue = parsed.error.issues[0]

    return {
      ok: false,
      error: issue?.message ?? "The page could not be saved.",
    }
  }

  const supabase = await createClient()

  const { data, error } = await supabase.rpc("save_page_draft", {
    target_workspace_id: workspaceId,
    target_store_id: storeId,
    page_document: parsed.data as never,
    expected_revision: expectedRevision,
    document_schema_version: parsed.data.schemaVersion,
  })

  if (error) {
    if (error.code === CONFLICT) {
      return {
        ok: false,
        error:
          "This page was changed somewhere else. Reload to get the latest version.",
        currentRevision: parseCurrentRevision(error.message),
      }
    }

    return { ok: false, error: "Could not save the page. Try again." }
  }

  const validation = validateDocument(parsed.data)

  return {
    ok: true,
    revision: data as number,
    issues: validation.issues,
    publishable: validation.publishable,
  }
}

/**
 * Validates, then publishes the stored draft.
 *
 * The validation runs on the *stored* draft rather than on a document passed in
 * by the caller, and the revision it validated is then handed to `publish_page`.
 * Both halves matter:
 *
 * - Validating an argument let a caller save a draft that fails the
 *   registry-aware checks and then publish a decoy document that passes them —
 *   the checks ran, but on something other than what got published.
 * - Passing the revision pins the validation to a specific row, so a save
 *   landing in between is a conflict rather than a silent publish of content
 *   that was never checked.
 *
 * This deliberately does not save: a save here would bump the revision a second
 * time and turn a concurrent autosave into a spurious conflict. The editor
 * awaits its autosave before calling in, so the stored draft is what is on
 * screen.
 */
export async function publishPage(
  workspaceId: string,
  storeId: string
): Promise<PublishResult> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "page.publish")) {
    return {
      ok: false,
      error: "You do not have permission to publish this page.",
    }
  }

  const supabase = await createClient()

  const { data: draft, error: draftError } = await supabase
    .from("page_drafts")
    .select("document, revision")
    .eq("workspace_id", workspaceId)
    .eq("store_id", storeId)
    .maybeSingle()

  if (draftError) {
    return { ok: false, error: "Could not load the page. Try again." }
  }

  if (!draft) {
    return { ok: false, error: "This page has no draft to publish." }
  }

  // Registry-aware validation is the gate. The database only checks that the
  // document is structurally sane.
  const validation = validateDocument(draft.document)

  if (!validation.publishable) {
    return {
      ok: false,
      error:
        validation.issues.length === 1
          ? "One thing needs fixing before this page can go live."
          : `${validation.issues.length} things need fixing before this page can go live.`,
      issues: validation.issues,
    }
  }

  const { data, error } = await supabase.rpc("publish_page", {
    target_workspace_id: workspaceId,
    target_store_id: storeId,
    expected_revision: draft.revision,
  })

  if (error) {
    if (error.code === CONFLICT) {
      return {
        ok: false,
        error:
          "This page changed while it was being published. Reload and try again.",
      }
    }

    return {
      ok: false,
      error:
        error.code === "22023"
          ? error.message
          : "Could not publish the page. Try again.",
    }
  }

  const publication = data as { id: string; sequence: number }

  // The storefront's resolver is cached, so without this a merchant would
  // publish and then still see the old page until the cache expired.
  //
  // `revalidateTag` with an explicit zero expiry, not `updateTag`: the resolver
  // is cached with `unstable_cache`, and only `revalidateTag` invalidates tags
  // registered that way — `updateTag` pairs with `cacheTag()` under a
  // `'use cache'` directive, which this project does not use. An `expire: 0`
  // profile expires the entry immediately, so the next request re-renders
  // instead of serving the stale page once more.
  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })

  return {
    ok: true,
    publicationId: publication.id,
    sequence: publication.sequence,
  }
}

/** Restores an earlier revision by publishing a new pointer to it. */
export async function rollbackPage(
  workspaceId: string,
  storeId: string,
  revisionId: string
): Promise<PageActionResult> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "page.publish")) {
    return {
      ok: false,
      error: "You do not have permission to publish this page.",
    }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("rollback_page", {
    target_workspace_id: workspaceId,
    target_store_id: storeId,
    target_revision_id: revisionId,
  })

  if (error) {
    return {
      ok: false,
      error:
        error.code === "22023"
          ? error.message
          : "Could not restore that version. Try again.",
    }
  }

  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })

  return { ok: true }
}

/** Removes public access without deleting anything. */
export async function unpublishPage(
  workspaceId: string,
  storeId: string
): Promise<PageActionResult> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "page.publish")) {
    return {
      ok: false,
      error: "You do not have permission to unpublish this page.",
    }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("unpublish_page", {
    target_workspace_id: workspaceId,
    target_store_id: storeId,
  })

  if (error) {
    return { ok: false, error: "Could not unpublish the store. Try again." }
  }

  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })

  return { ok: true }
}
