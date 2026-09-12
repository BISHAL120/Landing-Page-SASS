import { getLimit, getUsage, type UsageSnapshot } from "@/lib/entitlements/service"
import { PLATFORM_DOMAIN } from "@/lib/stores/schema"
import { createClient } from "@/lib/supabase/server"
import type { Database } from "@/lib/supabase/types"

export type Store = Database["public"]["Tables"]["stores"]["Row"]
export type StoreStatus = Database["public"]["Enums"]["store_status"]
export type Product = Database["public"]["Tables"]["products"]["Row"]
export type ProductImage = Database["public"]["Tables"]["product_images"]["Row"]
export type ProductVariant =
  Database["public"]["Tables"]["product_variants"]["Row"]
export type ProductAddon = Database["public"]["Tables"]["product_addons"]["Row"]
export type Domain = Database["public"]["Tables"]["domains"]["Row"]

export type StoreSummary = {
  id: string
  name: string
  subdomain: string
  status: StoreStatus
  currency: string
  createdAt: string
  /**
   * The hostname a shopper is served from - the canonical domain when one is
   * set, otherwise the platform subdomain.
   *
   * Resolved here rather than left to the caller as a subdomain, so a link
   * cannot be built from the platform subdomain after a custom domain has taken
   * over.
   */
  hostname: string
  /** Product title, when the store has one configured. */
  productTitle: string | null
  priceMinor: number | null
  productAvailability:
    Database["public"]["Enums"]["product_availability"] | null
}

export type StoreDetail = {
  store: Store
  product: Product | null
  settings: Database["public"]["Tables"]["store_settings"]["Row"] | null
  domains: Domain[]
  images: ProductImage[]
  variants: ProductVariant[]
  addons: ProductAddon[]
}

/**
 * Every store in a workspace, newest first.
 *
 * The product is joined because a single-product store is defined by its
 * product, so a list without one would not tell the merchant anything useful.
 */
export async function listStores(workspaceId: string): Promise<StoreSummary[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("stores")
    .select(
      "id, name, subdomain, status, currency, created_at, domains(hostname, is_canonical), products(title, price_minor, availability)"
    )
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })

  if (error || !data) {
    return []
  }

  return data.map((row) => {
    // PostgREST types the embedded relation as an array for a to-many join, but
    // `products_one_per_store` makes it at most one row. Handle both shapes so a
    // future change to that constraint surfaces here rather than as a crash.
    const product = Array.isArray(row.products) ? row.products[0] : row.products

    return {
      id: row.id,
      name: row.name,
      subdomain: row.subdomain,
      status: row.status,
      currency: row.currency,
      createdAt: row.created_at,
      hostname: canonicalHostname(row, row.domains ?? []),
      productTitle: product?.title ?? null,
      priceMinor: product?.price_minor ?? null,
      productAvailability: product?.availability ?? null,
    }
  })
}

/**
 * A single store with everything the detail and product pages render.
 *
 * Child collections come back in the same round trip and already ordered, so a
 * caller never has to remember to sort them by position.
 */
export async function getStoreDetail(
  workspaceId: string,
  storeId: string
): Promise<StoreDetail | null> {
  const supabase = await createClient()

  // Images, variants and add-ons belong to the product, so they are embedded
  // through `products` rather than off the store.
  const { data, error } = await supabase
    .from("stores")
    .select(
      "*, store_settings(*), domains(*), products(*, product_images(*), product_variants(*), product_addons(*))"
    )
    .eq("workspace_id", workspaceId)
    .eq("id", storeId)
    .maybeSingle()

  if (error || !data) {
    return null
  }

  const { products, store_settings, domains, ...store } = data

  const product = (Array.isArray(products) ? products[0] : products) ?? null

  const byPosition = <T extends { position: number }>(rows: T[]) =>
    [...rows].sort((a, b) => a.position - b.position)

  // Pull the embedded children out of the product row, and read them from
  // here. Destructuring rather than returning the row as-is keeps `product` a
  // plain Product, so a caller cannot come to depend on a join that is only
  // present on this one code path.
  const {
    product_images = [],
    product_variants = [],
    product_addons = [],
    ...productRow
  } = product ?? {}

  return {
    store,
    product: product ? (productRow as Product) : null,
    settings: Array.isArray(store_settings)
      ? store_settings[0]
      : store_settings,
    domains: domains ?? [],
    images: byPosition(product_images),
    variants: byPosition(product_variants),
    addons: byPosition(product_addons),
  }
}

/**
 * The store's canonical hostname, falling back to its platform subdomain.
 *
 * Takes the two fields it needs rather than a whole Store, so the overview can
 * resolve a hostname from a list row without fetching columns it will not use.
 */
export function canonicalHostname(
  store: Pick<Store, "subdomain">,
  domains: Pick<Domain, "hostname" | "is_canonical">[]
): string {
  const canonical = domains.find((domain) => domain.is_canonical)

  return canonical?.hostname ?? `${store.subdomain}.${PLATFORM_DOMAIN}`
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
