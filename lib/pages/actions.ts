"use server"

import { revalidateTag } from "next/cache"

import { requireUser } from "@/lib/auth/session"
import { databaseError } from "@/lib/db/errors"
import { withTenantTransaction } from "@/lib/db/tenant"
import {
  checkSectionOwnership,
  type SectionInstallDecision,
} from "@/lib/entitlements/service"
import { registryNameFor } from "@/lib/marketplace/catalog"
import { syncSectionInstallations } from "@/lib/marketplace/installations"
import { hasPermission } from "@/lib/permissions"
import { sectionKey } from "@/lib/sections/types"
import { validateDocument, type ValidationIssue } from "@/lib/sections/validate"
import { STOREFRONT_CACHE_TAG } from "@/lib/storefront/resolve"
import { getMembership } from "@/lib/tenancy/router"

import {
  getPageDraftDocumentFromDb,
  publishPageFromDb,
  rollbackPageFromDb,
  savePageDraftFromDb,
  unpublishPageFromDb,
} from "./repository"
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

/**
 * A section the save refused to add because the workspace does not own it.
 *
 * Structured rather than a sentence, because the editor has to recover: leaving
 * a refused section in the local document would make every later autosave fail
 * too, and the merchant would be stuck with an editor that silently cannot save.
 */
export type UnownedSection = {
  instanceId: string
  registryKey: string
  name: string | null
  reason: string | null
}

export type DraftSaveResult =
  | {
      ok: true
      revision: number
      issues: ValidationIssue[]
      publishable: boolean
    }
  | {
      ok: false
      error: string
      currentRevision?: number
      /**
       * The draft *was* stored, at this revision, but the marketplace
       * bookkeeping refused part of it. Carried so the editor's next save does
       * not see a spurious conflict.
       */
      revision?: number
      unowned?: UnownedSection[]
    }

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
 * The registry keys a stored document names.
 *
 * Understands nothing the schema does not: a document that cannot be parsed has
 * no keys, which only means the next save is treated as adding everything in it.
 */
function sectionKeysOf(document: unknown): Set<string> {
  const parsed = pageDocumentSchema.safeParse(document)

  if (!parsed.success) {
    return new Set()
  }

  return new Set(
    parsed.data.sections.map((section) =>
      sectionKey(section.component, section.variant, section.version)
    )
  )
}

/** The identity fields a section instance is judged on. */
type SectionIdentity = {
  instanceId: string
  component: string
  variant: string
  version: number
}

/**
 * The sections among `sections` that are in `keys` and were not allowed.
 *
 * Only newly added keys are ever gated, which is why `keys` is passed
 * separately: a section already on the page is grandfathered, and a decision map
 * that happens not to mention it must not be read as a refusal.
 */
function collectUnowned(
  sections: readonly SectionIdentity[],
  keys: ReadonlySet<string>,
  decisions: Record<string, SectionInstallDecision>
): UnownedSection[] {
  const unowned: UnownedSection[] = []

  for (const section of sections) {
    const key = sectionKey(section.component, section.variant, section.version)

    if (!keys.has(key) || decisions[key]?.allowed === true) {
      continue
    }

    unowned.push({
      instanceId: section.instanceId,
      registryKey: key,
      name: registryNameFor(section.component, section.variant, section.version),
      reason: decisions[key]?.reason ?? "UNKNOWN",
    })
  }

  return unowned
}

/**
 * The message for a refusal, used only as the failure string.
 *
 * The editor shows its own copy naming the section and its reason, because the
 * `unowned` list carries those; this is the fallback for a caller that only reads
 * `error`.
 */
const SECTION_REFUSED = "A section on this page is not included in your plan."

/** The schema version a stored document declares, for restoring it as it was. */
function schemaVersionOf(document: unknown, fallback: number): number {
  const parsed = pageDocumentSchema.safeParse(document)

  return parsed.success ? parsed.data.schemaVersion : fallback
}

/**
 * Saves the draft.
 *
 * Returns the validation issues alongside success rather than failing on them:
 * a draft that is not yet publishable is a normal state, and the merchant needs
 * to see what is outstanding without being blocked from saving.
 *
 * One thing does block a save: adding a marketplace section the workspace does
 * not own. That refusal names the sections so the editor can remove them, since
 * a save that keeps failing would leave the merchant unable to edit anything.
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

  // Marketplace ownership is enforced here, in the save path, because the
  // catalogue is keyed by compiled registry keys and SQL cannot tell an owned
  // variant from a merely named one without the registry.
  //
  // Only *newly added* variants are gated. A variant promoted to a premium tier,
  // or a plan that lapses, must not wedge a draft that already contains it
  // (requirement 8.4: disable new use, preserve existing data safely). A document
  // that removes and re-adds a section in one save is adding it, which is the
  // correct reading of the merchant's intent.
  let storedDraft: Awaited<ReturnType<typeof getPageDraftDocumentFromDb>>

  try {
    storedDraft = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getPageDraftDocumentFromDb(client, workspaceId, storeId)
    )
  } catch {
    return {
      ok: false,
      error: "Could not check the page before saving. Try again.",
    }
  }

  const previousKeys = sectionKeysOf(storedDraft?.document)
  const currentKeys = [
    ...new Set(
      parsed.data.sections.map((section) =>
        sectionKey(section.component, section.variant, section.version)
      )
    ),
  ]
  const newKeys = currentKeys.filter((key) => !previousKeys.has(key))
  // A removal matters too: the library should stop claiming a store uses a
  // section the document no longer names.
  const keysChanged =
    currentKeys.length !== previousKeys.size || newKeys.length > 0
  const newKeySet = new Set(newKeys)

  // Gate before writing anything, so a refusal leaves the stored draft exactly
  // as it was rather than half-updated.
  if (newKeys.length > 0) {
    const decisions = await checkSectionOwnership(workspaceId, newKeys)

    // Every requested key must be answered. An incomplete answer means the gate
    // could not be read — and a refusal is what tells the editor to take a
    // section off the page, so a dropped request must surface as a retryable
    // failure instead of a removal.
    const unanswered = newKeys.filter((key) => !(key in decisions))

    if (unanswered.length > 0) {
      return {
        ok: false,
        error: "Could not check your plan just now. Try again.",
      }
    }

    const unowned = collectUnowned(parsed.data.sections, newKeySet, decisions)

    if (unowned.length > 0) {
      return { ok: false, error: SECTION_REFUSED, unowned }
    }
  }

  let saved: Awaited<ReturnType<typeof savePageDraftFromDb>>

  try {
    saved = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) =>
        savePageDraftFromDb(client, {
          workspaceId,
          storeId,
          document: parsed.data,
          expectedRevision,
          schemaVersion: parsed.data.schemaVersion,
        })
    )
  } catch (error) {
    saved = { ok: false, message: databaseError(error).message }
  }

  if (!saved.ok) {
    if (saved.code === CONFLICT) {
      return {
        ok: false,
        error:
          "This page was changed somewhere else. Reload to get the latest version.",
        currentRevision: parseCurrentRevision(saved.message),
      }
    }

    return { ok: false, error: "Could not save the page. Try again." }
  }

  const revision = saved.revision

  // Record ownership and placements only now that the draft is stored. Doing it
  // before the save would let a save that then conflicts consume a plan slot for
  // a document that was never written.
  if (keysChanged) {
    const sync = await syncSectionInstallations({
      workspaceId,
      storeId,
      registryKeys: currentKeys,
      newRegistryKeys: newKeys,
    })

    // A failed call is bookkeeping that could not be written, not a reason to
    // discard a saved edit; the next structural change reconciles it.
    if (!sync.failed) {
      const unowned = collectUnowned(
        parsed.data.sections,
        newKeySet,
        sync.decisions
      )

      if (unowned.length > 0) {
        // A race: the gate allowed these a moment ago, so another tab took the
        // last included slot. The draft is already stored, so put it back the
        // way it was.
        //
        // This is what keeps "an unowned section is never in the stored draft"
        // true. `publish_page` validates the registry but not ownership — by
        // design, so a promoted section keeps publishing — so a draft left
        // holding an unowned section could otherwise reach a live store.
        let revisionToReport = revision

        if (storedDraft) {
          let restored: Awaited<ReturnType<typeof savePageDraftFromDb>>

          try {
            restored = await withTenantTransaction(
              { userId: user.id, workspaceId, actor: "user" },
              (client) =>
                savePageDraftFromDb(client, {
                  workspaceId,
                  storeId,
                  document: storedDraft.document,
                  expectedRevision: revision,
                  schemaVersion: schemaVersionOf(
                    storedDraft.document,
                    parsed.data.schemaVersion
                  ),
                })
            )
          } catch (error) {
            restored = { ok: false, message: databaseError(error).message }
          }

          if (!restored.ok) {
            // Most likely another tab wrote in between. The section stays in the
            // stored draft, so say so rather than implying the page is
            // consistent; the editor still takes it off the local copy, and that
            // save will reconcile.
            console.error(
              "[marketplace] could not restore the draft after refusing a section:",
              restored.message
            )
          } else {
            revisionToReport = restored.revision
          }
        }

        return {
          ok: false,
          error: SECTION_REFUSED,
          revision: revisionToReport,
          unowned,
        }
      }
    }
  }

  const validation = validateDocument(parsed.data)

  return {
    ok: true,
    revision,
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

  let draft: Awaited<ReturnType<typeof getPageDraftDocumentFromDb>>

  try {
    draft = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getPageDraftDocumentFromDb(client, workspaceId, storeId)
    )
  } catch {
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

  let result: Awaited<ReturnType<typeof publishPageFromDb>>

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) =>
        publishPageFromDb(client, {
          workspaceId,
          storeId,
          expectedRevision: draft.revision,
        })
    )
  } catch (error) {
    result = { ok: false, message: databaseError(error).message }
  }

  if (!result.ok) {
    if (result.code === CONFLICT) {
      return {
        ok: false,
        error:
          "This page changed while it was being published. Reload and try again.",
      }
    }

    return {
      ok: false,
      error:
        result.code === "22023"
          ? result.message
          : "Could not publish the page. Try again.",
    }
  }

  const publication = result.publication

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

  let result: Awaited<ReturnType<typeof rollbackPageFromDb>>

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) =>
        rollbackPageFromDb(client, {
          workspaceId,
          storeId,
          revisionId,
        })
    )
  } catch (error) {
    result = { ok: false, message: databaseError(error).message }
  }

  if (!result.ok) {
    return {
      ok: false,
      error:
        result.code === "22023"
          ? result.message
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

  let result: Awaited<ReturnType<typeof unpublishPageFromDb>>

  try {
    result = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => unpublishPageFromDb(client, { workspaceId, storeId })
    )
  } catch (error) {
    result = { ok: false, message: databaseError(error).message }
  }

  if (!result.ok) {
    return { ok: false, error: "Could not unpublish the store. Try again." }
  }

  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })

  return { ok: true }
}
