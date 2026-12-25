import { checkSectionOwnershipFromDb } from "@/lib/entitlements/repository"
import type { SectionInstallDecision } from "@/lib/entitlements/types"
import {
  query,
  rpc,
  rpcOne,
  type QueryClient,
} from "@/lib/db/query"
import { toNumberOrNull } from "@/lib/db/values"

import { registryNameFor } from "./catalog"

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
  entitlementType: MarketplaceEntitlementType
  amountMinor: number
  currency: string
  owned: boolean
  ownedSource: LibrarySource | null
  installedStoreIds: string[]
  allowed: boolean
  reason: string | null
  drift: boolean
}

export type MarketplaceAllowance = {
  hardLimit: number | null
  used: number
  remaining: number | null
  failed: boolean
}

export type SectionInstallSync = {
  decisions: Record<string, SectionInstallDecision>
  failed: boolean
}

const SOURCE_RANK: Record<LibrarySource, number> = {
  PURCHASE: 0,
  GRANT: 1,
  PLAN: 2,
  FREE: 3,
}

type ItemRow = {
  id: string
  slug: string
  name: string
  description: string | null
  category: string
  tags: string[] | null
  lifecycle: string
  sort_order: number
}

type VariantRow = {
  id: string
  item_id: string
  component: string
  variant: string
  version: number
  registry_key: string | null
  lifecycle: string
}

type PriceRow = {
  variant_id: string
  entitlement_type: MarketplaceEntitlementType
  currency: string
  amount_minor: number | string | null
}

type LibraryRow = {
  variant_id: string
  source: LibrarySource
}

type InstallRow = {
  variant_id: string
  store_id: string
}

export async function getMarketplaceAllowanceFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<MarketplaceAllowance> {
  try {
    const row = await rpcOne<{
      hard_limit: number | string | null
      used: number | string | null
      remaining: number | string | null
    }>(client, "workspace_marketplace_allowance", [workspaceId])

    if (!row) {
      return { hardLimit: null, used: 0, remaining: null, failed: true }
    }

    return {
      hardLimit: toNumberOrNull(row.hard_limit),
      used: toNumberOrNull(row.used) ?? 0,
      remaining: toNumberOrNull(row.remaining),
      failed: false,
    }
  } catch (error) {
    console.error(
      "[marketplace] could not read the marketplace allowance:",
      error instanceof Error ? error.message : String(error)
    )

    return { hardLimit: null, used: 0, remaining: null, failed: true }
  }
}

function emptyOnError<T>(run: Promise<T[]>): Promise<T[]> {
  return run.catch(() => [])
}

export async function loadCatalogEntriesFromDb(
  client: QueryClient,
  workspaceId: string,
  options: { withDecisions: boolean; ownedOnly: boolean }
): Promise<CatalogEntry[]> {
  const [items, variants, prices, library, installs] = await Promise.all([
    emptyOnError(
      query<ItemRow>(
        client,
        `select id, slug, name, description, category, tags, lifecycle, sort_order
         from public.marketplace_items
         order by sort_order asc`
      )
    ),
    emptyOnError(
      query<VariantRow>(
        client,
        `select id, item_id, component, variant, version, registry_key, lifecycle
         from public.marketplace_variants`
      )
    ),
    emptyOnError(
      query<PriceRow>(
        client,
        `select variant_id, entitlement_type, currency, amount_minor
         from public.marketplace_prices
         where active = true and active_to is null`
      )
    ),
    emptyOnError(
      query<LibraryRow>(
        client,
        `select variant_id, source
         from public.workspace_library_items
         where workspace_id = $1 and status = 'ACTIVE'`,
        [workspaceId]
      )
    ),
    emptyOnError(
      query<InstallRow>(
        client,
        `select variant_id, store_id
         from public.section_installations
         where workspace_id = $1 and removed_at is null`,
        [workspaceId]
      )
    ),
  ])

  const itemById = new Map(items.map((item) => [item.id, item]))
  const priceByVariant = new Map(prices.map((price) => [price.variant_id, price]))
  const itemIdByVariant = new Map(
    variants.map((variant) => [variant.id, variant.item_id])
  )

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
    const keys = variants
      .map((variant) => variant.registry_key)
      .filter((key): key is string => typeof key === "string" && key.length > 0)

    decisions = await checkSectionOwnershipFromDb(client, workspaceId, keys)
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
      name: definitionName ?? item.name,
      description: item.description,
      category: item.category,
      tags: item.tags ?? [],
      lifecycle: variant.lifecycle,
      registryKey,
      component: variant.component,
      variant: variant.variant,
      version: variant.version,
      entitlementType: price?.entitlement_type ?? "FREE",
      amountMinor: toNumberOrNull(price?.amount_minor) ?? 0,
      currency: price?.currency ?? "BDT",
      owned,
      ownedSource: ownedByItem.get(item.id) ?? null,
      installedStoreIds: storesByVariant.get(variant.id) ?? [],
      allowed: options.withDecisions ? decision?.allowed === true : owned,
      reason: options.withDecisions ? (decision?.reason ?? null) : null,
      drift: definitionName === null,
    })
  }

  return entries
}

export async function syncSectionInstallationsFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    registryKeys: readonly string[]
    newRegistryKeys: readonly string[]
  }
): Promise<SectionInstallSync> {
  let rows: {
    registry_key: string
    allowed: boolean | null
    source: string | null
    reason: string | null
  }[]

  try {
    rows = await rpc<{
      registry_key: string
      allowed: boolean | null
      source: string | null
      reason: string | null
    }>(client, "sync_section_installations", [
      input.workspaceId,
      input.storeId,
      [...input.registryKeys],
      [...input.newRegistryKeys],
    ])
  } catch (error) {
    console.error(
      "[marketplace] could not record section installations:",
      error instanceof Error ? error.message : String(error)
    )

    return { decisions: {}, failed: true }
  }

  const decisions: Record<string, SectionInstallDecision> = Object.fromEntries(
    rows.map((row) => [
      row.registry_key,
      {
        allowed: row.allowed === true,
        source: row.source ?? null,
        reason: row.reason ?? null,
      } satisfies SectionInstallDecision,
    ])
  )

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
