import { getCurrentUser } from "@/lib/auth/session"
import { withTenantTransaction } from "@/lib/db/tenant"
import { getLimit, getUsage, type UsageSnapshot } from "@/lib/entitlements/service"

import {
  getStoreDetailFromDb,
  listStoresFromDb,
  type Product,
  type ProductVariant,
  type StoreDetail,
  type StoreSummary,
} from "./repository"

export type {
  Domain,
  Product,
  ProductAddon,
  ProductImage,
  ProductVariant,
  Store,
  StoreDetail,
  StoreStatus,
  StoreSummary,
} from "./repository"
export { canonicalHostname } from "./repository"

/**
 * Every store in a workspace, newest first.
 */
export async function listStores(workspaceId: string): Promise<StoreSummary[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listStoresFromDb(client, workspaceId)
    )
  } catch {
    return []
  }
}

/**
 * A single store with everything the detail and product pages render.
 */
export async function getStoreDetail(
  workspaceId: string,
  storeId: string
): Promise<StoreDetail | null> {
  const user = await getCurrentUser()

  if (!user) {
    return null
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getStoreDetailFromDb(client, workspaceId, storeId)
    )
  } catch {
    return null
  }
}

/**
 * How many more stores the workspace may create.
 *
 * Used to explain the limit before a merchant fills in a form whose submit is
 * guaranteed to fail, rather than only after it fails.
 */
export type StoreAllowance = {
  limit: number | null
  used: number
  remaining: number | null
  canCreate: boolean
}

/**
 * The allowance implied by a `stores.max` usage snapshot.
 *
 * Separate from `getStoreAllowance` because the dashboard already fetches this
 * snapshot for its usage meter: recomputing the answer from it there avoids two
 * more round trips, and keeping the arithmetic in one place stops the two
 * answers from drifting apart.
 *
 * `hardLimit` is the limit snapshotted when the period opened, which is the
 * same number `reserve_usage` enforces against — so a mid-period plan change
 * cannot make this disagree with what creating a store actually does.
 */
export function storeAllowanceFromUsage(
  usage: UsageSnapshot | null
): StoreAllowance | null {
  if (!usage) {
    return null
  }

  const used = usage.used + usage.reserved

  return {
    limit: usage.hardLimit,
    used,
    remaining:
      usage.hardLimit === null ? null : Math.max(usage.hardLimit - used, 0),
    canCreate: usage.hardLimit === null || used < usage.hardLimit,
  }
}

/**
 * How many stores the workspace may still create.
 *
 * `used` counts committed and in-flight reservations, so a store being created
 * right now is not offered as a free slot to a second tab.
 */
export async function getStoreAllowance(
  workspaceId: string
): Promise<StoreAllowance> {
  const [limit, usage] = await Promise.all([
    getLimit(workspaceId, "stores.max"),
    getUsage(workspaceId, "stores.max"),
  ])

  return (
    storeAllowanceFromUsage(usage) ?? {
      // No usage row means the resource is not metered on this plan, so the
      // entitlement's own limit is the only answer available.
      limit,
      used: 0,
      remaining: limit,
      canCreate: limit === null || limit > 0,
    }
  )
}

/**
 * The range a shopper can actually pay.
 *
 * Variants override the base price, so a product with variants advertises the
 * range rather than the base figure, which would understate it.
 */
export function priceRange(
  product: Product,
  variants: ProductVariant[]
): { minMinor: number; maxMinor: number } {
  const active = variants.filter((variant) => variant.is_active)

  if (active.length === 0) {
    return { minMinor: product.price_minor, maxMinor: product.price_minor }
  }

  const prices = active.map((variant) => variant.price_minor)

  return { minMinor: Math.min(...prices), maxMinor: Math.max(...prices) }
}

/** Total sellable stock, aggregated across variants when they exist. */
export function totalStock(
  product: Product,
  variants: ProductVariant[]
): number | null {
  if (!product.track_inventory) {
    return null
  }

  const active = variants.filter((variant) => variant.is_active)

  if (active.length === 0) {
    return product.stock_quantity
  }

  return active.reduce((sum, variant) => sum + variant.stock_quantity, 0)
}
