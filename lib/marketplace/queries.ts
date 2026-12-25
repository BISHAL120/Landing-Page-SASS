import { getCurrentUser } from "@/lib/auth/session"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import {
  getMarketplaceAllowanceFromDb,
  loadCatalogEntriesFromDb,
  type CatalogEntry,
  type MarketplaceAllowance,
  type MarketplaceEntitlementType,
} from "./repository"

export type {
  CatalogEntry,
  LibrarySource,
  MarketplaceAllowance,
  MarketplaceEntitlementType,
} from "./repository"

/** What the editor needs to know about one variant, keyed by registry key. */
export type SectionAccess = {
  registryKey: string
  name: string | null
  entitlementType: MarketplaceEntitlementType
  owned: boolean
  allowed: boolean
  reason: string | null
}

export async function getMarketplaceAllowance(
  workspaceId: string
): Promise<MarketplaceAllowance> {
  const user = await getCurrentUser()

  if (!user) {
    return { hardLimit: null, used: 0, remaining: null, failed: true }
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getMarketplaceAllowanceFromDb(client, workspaceId)
    )
  } catch {
    return { hardLimit: null, used: 0, remaining: null, failed: true }
  }
}

async function loadCatalogEntries(
  workspaceId: string,
  options: { withDecisions: boolean; ownedOnly: boolean }
): Promise<CatalogEntry[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => loadCatalogEntriesFromDb(client, workspaceId, options)
    )
  } catch {
    return []
  }
}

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

export async function getWorkspaceLibrary(
  workspaceId: string
): Promise<CatalogEntry[]> {
  return loadCatalogEntries(workspaceId, {
    withDecisions: false,
    ownedOnly: true,
  })
}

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
