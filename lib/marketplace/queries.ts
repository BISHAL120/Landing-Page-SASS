import {
  checkSectionOwnership,
  type SectionInstallDecision,
} from "@/lib/entitlements/service"
import { createClient } from "@/lib/supabase/server"
import { registryNameFor } from "./catalog"

/**
 * Marketplace reads.
 *
 * Everything here runs as the signed-in member, so RLS does the tenant scoping
 * and there is no service-role client in this module. The one decision that is
 * *not* a read — "may this workspace install this variant" — is answered by
 * `can_install_sections()` rather than by re-implementing the rule in
 * TypeScript, so the catalogue, the editor and the save path cannot disagree
 * about what is available.
 */

export type MarketplaceEntitlementType = "FREE" | "PLAN" | "PURCHASE"
export type LibrarySource = "FREE" | "PLAN" | "PURCHASE" | "GRANT"

export type CatalogEntry = {
  variantId: string
  itemId: string
  itemSlug: string
  name: string
  description: string | null
  category: string
  tags: string[]
  lifecycle: string
  registryKey: string
  component: string
  variant: string
  version: number
  /** How this variant may be obtained. */
  entitlementType: MarketplaceEntitlementType
  amountMinor: number
  currency: string
  /** True when the workspace owns any version of this item. */
  owned: boolean
  ownedSource: LibrarySource | null
  /** Stores in this workspace the section is currently placed on. */
  installedStoreIds: string[]
  allowed: boolean
  reason: string | null
  /** True when this build cannot resolve the registry key — removed from code. */
  drift: boolean
}

export type MarketplaceAllowance = {
  hardLimit: number | null
  used: number
  remaining: number | null
  /**
   * True when the allowance could not be read. `hardLimit` is then meaningless,
   * so callers must not render it as "your plan includes nothing".
   */
  failed: boolean
}

/** What the editor needs to know about one variant, keyed by registry key. */
export type SectionAccess = {
  registryKey: string
  name: string | null
  entitlementType: MarketplaceEntitlementType
  owned: boolean
  allowed: boolean
  reason: string | null
}

/** A stronger claim wins when a workspace owns a variant more than one way. */
const SOURCE_RANK: Record<LibrarySource, number> = {
  PURCHASE: 0,
  GRANT: 1,
  PLAN: 2,
  FREE: 3,
}

export async function getMarketplaceAllowance(
  workspaceId: string
): Promise<MarketplaceAllowance> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("workspace_marketplace_allowance", {
    target_workspace_id: workspaceId,
  })

  const row = data?.[0]

  if (error || !row) {
    // Reported as unreadable, not as zero. "Your plan does not include premium
    // sections" is a statement about the merchant's plan, and asserting it
    // during an outage is a lie somebody in support has to unpick.
    console.error(
      "[marketplace] could not read the marketplace allowance:",
      error?.message ?? "no rows returned"
    )

    return { hardLimit: null, used: 0, remaining: null, failed: true }
  }

  return {
    hardLimit: row.hard_limit ?? null,
    used: row.used ?? 0,
    remaining: row.remaining ?? null,
    failed: false,
  }
}

/**
 * Assembles catalogue entries from the tables.
 *
 * `withDecisions` asks the gate about every variant, which only the browse
 * screen needs; the library screen shows what the workspace already owns, so for
 * it every listed entry is allowed by definition and the round trip is skipped.
 */
async function loadCatalogEntries(
  workspaceId: string,
  options: { withDecisions: boolean; ownedOnly: boolean }
): Promise<CatalogEntry[]> {
  const supabase = await createClient()

  const [itemsResult, variantsResult, pricesResult, libraryResult, installsResult] =
    await Promise.all([
      supabase
        .from("marketplace_items")
        .select("id, slug, name, description, category, tags, lifecycle, sort_order")
        .order("sort_order"),
      supabase
        .from("marketplace_variants")
        .select("id, item_id, component, variant, version, registry_key, lifecycle"),
      supabase
        .from("marketplace_prices")
        .select("variant_id, entitlement_type, currency, amount_minor")
        .eq("active", true)
        .is("active_to", null),
      supabase
        .from("workspace_library_items")
        .select("variant_id, source")
        .eq("workspace_id", workspaceId)
        .eq("status", "ACTIVE"),
      supabase
        .from("section_installations")
        .select("variant_id, store_id")
        .eq("workspace_id", workspaceId)
        .is("removed_at", null),
    ])

  const items = itemsResult.data ?? []
  const variants = variantsResult.data ?? []
  const prices = pricesResult.data ?? []
  const library = libraryResult.data ?? []
  const installs = installsResult.data ?? []

  const itemById = new Map(items.map((item) => [item.id, item]))
  const priceByVariant = new Map(prices.map((price) => [price.variant_id, price]))
  const itemIdByVariant = new Map(
    variants.map((variant) => [variant.id, variant.item_id])
  )

  // Ownership resolves through the item, matching the SQL: owning any version of
  // a section owns the section. The strongest source wins so the badge says
  // "purchased" rather than "free" for a workspace that has both.
  const ownedByItem = new Map<string, LibrarySource>()

  for (const row of library) {
    const itemId = itemIdByVariant.get(row.variant_id)

    if (!itemId) continue

    const source = row.source as LibrarySource
    const current = ownedByItem.get(itemId)

    if (!current || SOURCE_RANK[source] < SOURCE_RANK[current]) {
      ownedByItem.set(itemId, source)
    }
  }

  const storesByVariant = new Map<string, string[]>()

  for (const row of installs) {
    const list = storesByVariant.get(row.variant_id) ?? []
    list.push(row.store_id)
    storesByVariant.set(row.variant_id, list)
  }

  let decisions: Record<string, SectionInstallDecision> = {}

  if (options.withDecisions) {
    // The gate is asked about every variant in the catalogue, in one call, so
    // the answer shown here is the answer the write path enforces.
    const keys = variants
      .map((variant) => variant.registry_key)
      .filter((key): key is string => typeof key === "string" && key.length > 0)

    decisions = await checkSectionOwnership(workspaceId, keys)
  }

  const entries: CatalogEntry[] = []

  for (const variant of variants) {
    const item = itemById.get(variant.item_id)

    if (!item) continue

    const registryKey = variant.registry_key

    if (!registryKey) continue

    const owned = ownedByItem.has(item.id)

    if (options.ownedOnly && !owned) continue

    const price = priceByVariant.get(variant.id)
    const decision = decisions[registryKey]
    const definitionName = registryNameFor(
      variant.component,
      variant.variant,
      variant.version
    )

    entries.push({
      variantId: variant.id,
      itemId: item.id,
      itemSlug: item.slug,
      // Presentation is code-owned: the registry's name wins when it resolves,
      // and the catalogue's own name is the fallback for a removed variant.
      name: definitionName ?? item.name,
      description: item.description,
      category: item.category,
      tags: item.tags ?? [],
      lifecycle: variant.lifecycle,
      registryKey,
      component: variant.component,
      variant: variant.variant,
      version: variant.version,
      entitlementType: (price?.entitlement_type ??
        "FREE") as MarketplaceEntitlementType,
      amountMinor: price?.amount_minor ?? 0,
      currency: price?.currency ?? "USD",
      owned,
      ownedSource: ownedByItem.get(item.id) ?? null,
      installedStoreIds: storesByVariant.get(variant.id) ?? [],
      // Awaiting a decision the gate did not give is neither allowed nor
      // refused: a missing entry means the gate could not be read. Denying
      // everything would hide the merchant's own catalogue, and allowing
      // everything would overstate what they can use, so it shows as unavailable
      // and says nothing — the save path is the thing that really decides.
      allowed: options.withDecisions ? decision?.allowed === true : owned,
      reason: options.withDecisions ? (decision?.reason ?? null) : null,
      drift: definitionName === null,
    })
  }

  return entries
}

/**
 * The catalogue as this workspace sees it, with ownership and the install
 * decision already resolved.
 */
export async function getCatalog(workspaceId: string): Promise<{
  entries: CatalogEntry[]
  allowance: MarketplaceAllowance
}> {
  const [entries, allowance] = await Promise.all([
    loadCatalogEntries(workspaceId, { withDecisions: true, ownedOnly: false }),
    getMarketplaceAllowance(workspaceId),
  ])

  return { entries, allowance }
}

/** What the workspace owns, for the library screen. No gate round trip. */
export async function getWorkspaceLibrary(
  workspaceId: string
): Promise<CatalogEntry[]> {
  return loadCatalogEntries(workspaceId, {
    withDecisions: false,
    ownedOnly: true,
  })
}

/** The editor's projection of the catalogue, keyed by registry key. */
export function sectionAccessMap(entries: CatalogEntry[]): Record<string, SectionAccess> {
  return Object.fromEntries(
    entries.map((entry) => [
      entry.registryKey,
      {
        registryKey: entry.registryKey,
        name: entry.name,
        entitlementType: entry.entitlementType,
        owned: entry.owned,
        allowed: entry.allowed,
        reason: entry.reason,
      } satisfies SectionAccess,
    ])
  )
}
