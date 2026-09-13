"use server"

import { revalidatePath } from "next/cache"

import { requirePlatformAdmin } from "@/lib/admin/guard"
import { registryCatalogPayload } from "@/lib/marketplace/catalog"
import { createClient } from "@/lib/supabase/server"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * Admin writes.
 *
 * Unlike the reads, these go through the **operator's own session** rather than
 * the service client. The functions they call check `is_platform_admin()`, which
 * reads `auth.uid()` - a service-role call has none, so it would be refused by
 * the very guard that makes them safe.
 *
 * They are still server actions, so the browser cannot reach the functions
 * without a session that passes that check.
 */

export type AdminResult = { ok: true } | { ok: false; error: string }

export type PlanPriceInput = {
  currency: string
  interval: string
  amountMinor: number
}

/** Feature key to value. `null` is unlimited; omitting a key revokes it. */
export type PlanEntitlementsInput = Record<string, number | boolean | null>

export async function savePlan(input: {
  planId: string
  name: string
  description: string
  sortOrder: number
  prices: PlanPriceInput[]
  entitlements: PlanEntitlementsInput
  applyToSubscribers: boolean
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  if (input.name.trim().length === 0) {
    return { ok: false, error: "A plan needs a name." }
  }

  if (input.prices.length === 0) {
    return { ok: false, error: "A plan needs at least one price." }
  }

  if (input.prices.some((price) => price.amountMinor < 0)) {
    return { ok: false, error: "A price cannot be negative." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_save_plan", {
    p_plan_id: input.planId,
    p_name: input.name.trim(),
    p_description: input.description.trim(),
    p_sort_order: input.sortOrder,
    p_prices: input.prices as never,
    p_entitlements: input.entitlements as never,
    p_apply_to_subscribers: input.applyToSubscribers,
  })

  if (error) {
    // The function raises 22023 with a message written for an operator, so it is
    // passed through rather than replaced with something vaguer.
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to edit plans." }
    }

    console.error("[admin] could not save the plan:", error.message)
    return { ok: false, error: "Could not save the plan. Try again." }
  }

  // A plan change alters what the dashboard and the public pricing page show.
  revalidatePath("/admin/plans")
  revalidatePath("/dashboard")
  revalidatePath("/")

  return { ok: true }
}

export async function saveFeature(input: {
  key: string
  name: string
  description: string
  valueType: string
  unit: string
  isMetered: boolean
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_save_feature", {
    p_key: input.key.trim(),
    p_name: input.name.trim(),
    p_description: input.description.trim(),
    p_value_type: input.valueType,
    p_unit: input.unit.trim(),
    p_is_metered: input.isMetered,
  })

  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "23505" || error.code === "23514") {
      return { ok: false, error: "That feature key is already taken." }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to edit features." }
    }

    console.error("[admin] could not save the feature:", error.message)
    return { ok: false, error: "Could not save the feature. Try again." }
  }

  revalidatePath("/admin/plans")

  return { ok: true }
}

// ---------------------------------------------------------------------------
// Marketplace
// ---------------------------------------------------------------------------

export type AdminSyncResult =
  | { ok: true; synced: number }
  | { ok: false; error: string }

/**
 * Publishes anything the catalogue is missing from the compiled registry.
 *
 * Insert-only on the database side, so running it again is harmless and cannot
 * undo an operator's edits.
 */
export async function syncMarketplaceCatalog(): Promise<AdminSyncResult> {
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { data, error } = await supabase.rpc("admin_sync_marketplace_catalog", {
    p_variants: registryCatalogPayload() as never,
  })

  if (error) {
    if (error.code === "42501") {
      return {
        ok: false,
        error: "You are not authorized to edit the catalogue.",
      }
    }

    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    console.error(
      "[admin] could not sync the marketplace catalogue:",
      error.message
    )
    return { ok: false, error: "Could not sync the catalogue. Try again." }
  }

  revalidatePath("/admin/marketplace")

  return { ok: true, synced: typeof data === "number" ? data : 0 }
}

/**
 * Sets a variant's lifecycle and how it may be obtained. Promoting a variant to
 * PLAN is the action that makes a section premium.
 */
export async function saveMarketplaceVariant(input: {
  variantId: string
  lifecycle: string
  entitlementType: string
  currency: string
  amountMinor: number
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_save_marketplace_variant", {
    p_variant_id: input.variantId,
    p_lifecycle: input.lifecycle,
    p_entitlement_type: input.entitlementType,
    p_currency: input.currency.trim(),
    p_amount_minor: input.amountMinor,
  })

  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "42501") {
      return {
        ok: false,
        error: "You are not authorized to edit the catalogue.",
      }
    }

    console.error(
      "[admin] could not save the marketplace variant:",
      error.message
    )
    return { ok: false, error: "Could not save the section. Try again." }
  }

  revalidatePath("/admin/marketplace")
  revalidatePath("/dashboard")

  return { ok: true }
}

export async function grantMarketplaceVariant(input: {
  workspaceId: string
  variantId: string
  reason: string
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_grant_marketplace_variant", {
    p_workspace_id: input.workspaceId,
    p_variant_id: input.variantId,
    p_reason: input.reason.trim(),
  })

  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to grant sections." }
    }

    console.error("[admin] could not grant the section:", error.message)
    return { ok: false, error: "Could not grant the section. Try again." }
  }

  revalidatePath("/admin/marketplace")
  revalidatePath("/dashboard")

  return { ok: true }
}

export async function revokeMarketplaceVariant(input: {
  workspaceId: string
  variantId: string
  reason: string
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_revoke_marketplace_variant", {
    p_workspace_id: input.workspaceId,
    p_variant_id: input.variantId,
    p_reason: input.reason.trim(),
  })

  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to revoke sections." }
    }

    console.error("[admin] could not revoke the section:", error.message)
    return { ok: false, error: "Could not revoke the section. Try again." }
  }

  revalidatePath("/admin/marketplace")
  revalidatePath("/dashboard")

  return { ok: true }
}

export type AdminWorkspaceOption = {
  id: string
  name: string
  slug: string
}

/**
 * Workspace lookup for the grant screen.
 *
 * Two lookups rather than one `.or()` filter: a comma or a bracket in the search
 * text would otherwise be parsed as PostgREST filter syntax rather than searched
 * for. The operator guard is what makes the service client appropriate here.
 */
export async function searchWorkspaces(
  query: string
): Promise<AdminWorkspaceOption[]> {
  await requirePlatformAdmin()

  const trimmed = query.trim()

  if (trimmed.length === 0) {
    return []
  }

  // `%` and `_` are ILIKE wildcards. Escaped so a search for a literal character
  // matches it, and so an operator cannot widen a lookup by accident. The
  // backslash is escaped first, or it would escape the escapes.
  const pattern = `%${trimmed.replace(/[\\%_]/g, (character) => `\\${character}`)}%`

  const supabase = createServiceClient()

  const [bySlug, byName] = await Promise.all([
    supabase
      .from("workspaces")
      .select("id, name, slug")
      .ilike("slug", pattern)
      .limit(10),
    supabase
      .from("workspaces")
      .select("id, name, slug")
      .ilike("name", pattern)
      .limit(10),
  ])

  const merged = new Map<string, AdminWorkspaceOption>()

  for (const row of [...(bySlug.data ?? []), ...(byName.data ?? [])]) {
    merged.set(row.id, { id: row.id, name: row.name, slug: row.slug })
  }

  return [...merged.values()].slice(0, 10)
}
