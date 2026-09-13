import type { SectionInstallDecision } from "@/lib/entitlements/service"
import { createClient } from "@/lib/supabase/server"

/**
 * The marketplace's write side, called by the page save path.
 *
 * `sync_section_installations` records ownership for sections a save is adding
 * and brings the store's recorded placements in line with the document. It
 * returns its decisions rather than raising, because the save path has to report
 * *which* sections were refused so the editor can take them back out.
 *
 * A failed call is reported separately from a refusal. The two are very
 * different: a refusal means the workspace cannot have that section, and the
 * save must not stand; a failure means the bookkeeping could not be written,
 * which is not a reason to throw away a merchant's edit. The next structural
 * save reconciles it, so the record is eventually consistent — and a stale
 * library row is a far smaller problem than a page the merchant cannot save.
 */

export type SectionInstallSync = {
  /** Decisions for the keys the save was adding. Empty when the RPC failed. */
  decisions: Record<string, SectionInstallDecision>
  /** True when the call itself did not complete. */
  failed: boolean
}

export async function syncSectionInstallations(input: {
  workspaceId: string
  storeId: string
  /** Every registry key the document names. */
  registryKeys: readonly string[]
  /** Only the keys this save is adding. */
  newRegistryKeys: readonly string[]
}): Promise<SectionInstallSync> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("sync_section_installations", {
    target_workspace_id: input.workspaceId,
    target_store_id: input.storeId,
    target_registry_keys: [...input.registryKeys],
    target_new_registry_keys: [...input.newRegistryKeys],
  })

  if (error || !data) {
    console.error(
      "[marketplace] could not record section installations:",
      error?.message ?? "no rows returned"
    )

    return { decisions: {}, failed: true }
  }

  const decisions: Record<string, SectionInstallDecision> = Object.fromEntries(
    data.map((row) => [
      row.registry_key,
      {
        allowed: row.allowed === true,
        source: row.source ?? null,
        reason: row.reason ?? null,
      } satisfies SectionInstallDecision,
    ])
  )

  // The function answers for every key it was asked about. A gap means the
  // answer is incomplete, and an incomplete answer must not be read as a
  // refusal: that would take sections off a merchant's page.
  const unanswered = input.newRegistryKeys.filter((key) => !(key in decisions))

  if (unanswered.length > 0) {
    console.error(
      "[marketplace] the install gate did not answer for:",
      unanswered.join(", ")
    )

    return { decisions: {}, failed: true }
  }

  return { decisions, failed: false }
}
