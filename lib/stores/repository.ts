import { databaseError } from "@/lib/db/errors"
import {
  query,
  queryOne,
  rpc,
  rpcOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import {
  toIsoString,
  toIsoStringOrNull,
  toNumberOrNull,
} from "@/lib/db/values"
import { PLATFORM_DOMAIN } from "@/lib/stores/schema"

type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type StoreStatus = "DRAFT" | "PUBLISHED" | "UNPUBLISHED" | "SUSPENDED"
export type ProductAvailability = "DRAFT" | "AVAILABLE" | "SOLD_OUT" | "ARCHIVED"
export type DomainType = "SUBDOMAIN" | "CUSTOM"
export type DomainStatus = "PENDING" | "VERIFYING" | "ACTIVE" | "FAILED" | "REMOVED"

export type Store = {
  id: string
  workspace_id: string
  name: string
  subdomain: string
  status: StoreStatus
  currency: string
  locale: string
  timezone: string
  created_by: string
  created_at: string
  updated_at: string
}

export type StoreSettingsRow = {
  store_id: string
  workspace_id: string
  tagline: string | null
  description: string | null
  contact_email: string | null
  support_url: string | null
  seo_title: string | null
  seo_description: string | null
  whatsapp_number: string | null
  duplicate_window_minutes: number
  branding: Json
  notifications: Json
  created_at: string
  updated_at: string
  analytics_consent_mode: "OPTIONAL" | "REQUIRED"
  cod_enabled: boolean
  delivery_inside_dhaka_minor: number
  delivery_outside_dhaka_minor: number
  free_delivery_threshold_minor: number | null
  cod_advance_type: "NONE" | "DELIVERY_CHARGE" | "FIXED" | "PERCENT"
  cod_advance_fixed_minor: number
  cod_advance_percent: number
  cod_bkash_number: string | null
  cod_nagad_number: string | null
}

export type Product = {
  id: string
  workspace_id: string
  store_id: string
  title: string
  description: string | null
  price_minor: number
  compare_at_price_minor: number | null
  currency: string
  availability: ProductAvailability
  summary: string | null
  sku: string | null
  cost_per_item_minor: number | null
  track_inventory: boolean
  stock_quantity: number
  low_stock_threshold: number | null
  allow_backorder: boolean
  requires_shipping: boolean
  weight_grams: number | null
  taxable: boolean
  meta_title: string | null
  meta_description: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
}

export type ProductImage = {
  id: string
  workspace_id: string
  product_id: string
  storage_path: string
  alt_text: string | null
  position: number
  is_primary: boolean
  created_at: string
  byte_size: number
}

export type ProductVariant = {
  id: string
  workspace_id: string
  product_id: string
  name: string
  sku: string | null
  price_minor: number
  compare_at_price_minor: number | null
  stock_quantity: number
  is_active: boolean
  position: number
  created_at: string
  updated_at: string
}

export type ProductAddon = {
  id: string
  workspace_id: string
  product_id: string
  name: string
  description: string | null
  price_minor: number
  max_quantity: number
  is_optional: boolean
  is_active: boolean
  position: number
  created_at: string
  updated_at: string
}

export type Domain = {
  id: string
  workspace_id: string
  store_id: string
  hostname: string
  type: DomainType
  status: DomainStatus
  is_canonical: boolean
  provider_reference: string | null
  verified_at: string | null
  last_checked_at: string | null
  last_error: string | null
  created_at: string
  updated_at: string
  verification_token: string | null
  certificate_status: string
  activated_at: string | null
}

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
  productAvailability: ProductAvailability | null
}

export type StoreDetail = {
  store: Store
  product: Product | null
  settings: StoreSettingsRow | null
  domains: Domain[]
  images: ProductImage[]
  variants: ProductVariant[]
  addons: ProductAddon[]
}

type RawRow = Record<string, unknown>

function mapStoreRow(row: RawRow): Store {
  return {
    ...(row as Store),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  }
}

function mapStoreSettingsRow(row: RawRow): StoreSettingsRow {
  return {
    ...(row as StoreSettingsRow),
    duplicate_window_minutes:
      toNumberOrNull(row.duplicate_window_minutes) ?? 60,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  }
}

function mapProductRow(row: RawRow): Product {
  return {
    ...(row as Product),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  }
}

function mapDomainRow(row: RawRow): Domain {
  return {
    ...(row as Domain),
    verified_at: toIsoStringOrNull(row.verified_at),
    last_checked_at: toIsoStringOrNull(row.last_checked_at),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
    activated_at: toIsoStringOrNull(row.activated_at),
  }
}

function mapProductImageRow(row: RawRow): ProductImage {
  return {
    ...(row as ProductImage),
    byte_size: toNumberOrNull(row.byte_size) ?? 0,
    created_at: toIsoString(row.created_at),
  }
}

function mapProductVariantRow(row: RawRow): ProductVariant {
  return {
    ...(row as ProductVariant),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  }
}

function mapProductAddonRow(row: RawRow): ProductAddon {
  return {
    ...(row as ProductAddon),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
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

type StoreListRow = {
  id: string
  name: string
  subdomain: string
  status: StoreStatus
  currency: string
  created_at: unknown
  product_title: string | null
  product_price_minor: number | null
  product_availability: StoreSummary["productAvailability"]
}

type StoreDomainRow = {
  store_id: string
  hostname: string
  is_canonical: boolean
}

/**
 * Every store in a workspace, newest first.
 *
 * The product is joined because a single-product store is defined by its
 * product, so a list without one would not tell the merchant anything useful.
 */
export async function listStoresFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<StoreSummary[]> {
  try {
    const rows = await query<StoreListRow>(
      client,
      `select s.id, s.name, s.subdomain, s.status, s.currency, s.created_at,
              p.title as product_title,
              p.price_minor as product_price_minor,
              p.availability as product_availability
       from public.stores s
       left join lateral (
         select pr.title, pr.price_minor, pr.availability
         from public.products pr
         where pr.store_id = s.id and pr.workspace_id = s.workspace_id
         order by pr.created_at asc
         limit 1
       ) p on true
       where s.workspace_id = $1
       order by s.created_at desc`,
      [workspaceId]
    )

    const storeIds = rows.map((row) => row.id)
    const domains = storeIds.length
      ? await query<StoreDomainRow>(
          client,
          `select store_id, hostname, is_canonical
           from public.domains
           where workspace_id = $1 and store_id = any($2::uuid[])`,
          [workspaceId, storeIds]
        )
      : []

    const domainsByStore = new Map<string, StoreDomainRow[]>()

    for (const domain of domains) {
      const list = domainsByStore.get(domain.store_id) ?? []
      list.push(domain)
      domainsByStore.set(domain.store_id, list)
    }

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      subdomain: row.subdomain,
      status: row.status,
      currency: row.currency,
      createdAt: toIsoString(row.created_at),
      hostname: canonicalHostname(
        { subdomain: row.subdomain },
        domainsByStore.get(row.id) ?? []
      ),
      productTitle: row.product_title ?? null,
      priceMinor: row.product_price_minor ?? null,
      productAvailability: row.product_availability ?? null,
    }))
  } catch {
    return []
  }
}

/**
 * A single store with everything the detail and product pages render.
 *
 * Child collections come back ordered so a caller never has to remember to sort
 * them by position.
 */
export async function getStoreDetailFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string
): Promise<StoreDetail | null> {
  try {
    const storeRow = await queryOne<RawRow>(
      client,
      `select * from public.stores where workspace_id = $1 and id = $2`,
      [workspaceId, storeId]
    )

    if (!storeRow) {
      return null
    }

    const settingsRow = await queryOne<RawRow>(
      client,
      `select * from public.store_settings
       where workspace_id = $1 and store_id = $2`,
      [workspaceId, storeId]
    )

    const domainRows = await query<RawRow>(
      client,
      `select * from public.domains
       where workspace_id = $1 and store_id = $2
       order by created_at asc, id asc`,
      [workspaceId, storeId]
    )

    const productRow = await queryOne<RawRow>(
      client,
      `select * from public.products
       where workspace_id = $1 and store_id = $2
       order by created_at asc
       limit 1`,
      [workspaceId, storeId]
    )

    let imageRows: RawRow[] = []
    let variantRows: RawRow[] = []
    let addonRows: RawRow[] = []

    if (productRow) {
      const productId = productRow.id as string

      ;[imageRows, variantRows, addonRows] = await Promise.all([
        query<RawRow>(
          client,
          `select * from public.product_images
           where workspace_id = $1 and product_id = $2
           order by position asc, id asc`,
          [workspaceId, productId]
        ),
        query<RawRow>(
          client,
          `select * from public.product_variants
           where workspace_id = $1 and product_id = $2
           order by position asc, id asc`,
          [workspaceId, productId]
        ),
        query<RawRow>(
          client,
          `select * from public.product_addons
           where workspace_id = $1 and product_id = $2
           order by position asc, id asc`,
          [workspaceId, productId]
        ),
      ])
    }

    const byPosition = <T extends { position: number }>(rows: T[]) =>
      [...rows].sort((a, b) => a.position - b.position)

    return {
      store: mapStoreRow(storeRow),
      product: productRow ? mapProductRow(productRow) : null,
      settings: settingsRow ? mapStoreSettingsRow(settingsRow) : null,
      domains: domainRows.map(mapDomainRow),
      images: byPosition(imageRows.map(mapProductImageRow)),
      variants: byPosition(variantRows.map(mapProductVariantRow)),
      addons: byPosition(addonRows.map(mapProductAddonRow)),
    }
  } catch {
    return null
  }
}

export type CreateStoreOutcome =
  | { ok: true; storeId: string; subdomain: string }
  | {
      ok: false
      kind: "unique" | "limit" | "error"
      code?: string
      message: string
    }

export async function createStoreFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    name: string
    subdomain: string
    currency: string
  }
): Promise<CreateStoreOutcome> {
  try {
    const row = await rpcOne<{ id: string; subdomain: string }>(
      client,
      "create_store",
      [input.workspaceId, input.name, input.subdomain, input.currency]
    )

    if (!row) {
      return {
        ok: false,
        kind: "error",
        message: "No store was created",
      }
    }

    return { ok: true, storeId: row.id, subdomain: row.subdomain }
  } catch (error) {
    const info = databaseError(error)

    if (info.code === "23505") {
      return {
        ok: false,
        kind: "unique",
        code: info.code,
        message: info.message,
      }
    }

    if (info.code === "P0003" || info.code === "P0005") {
      return {
        ok: false,
        kind: "limit",
        code: info.code,
        message: info.message,
      }
    }

    return { ok: false, kind: "error", code: info.code, message: info.message }
  }
}

export async function isStoreSubdomainAvailableFromDb(
  client: QueryClient,
  candidate: string
): Promise<boolean> {
  const available = await rpcScalar<boolean>(
    client,
    "store_subdomain_available",
    [candidate]
  )

  return available === true
}

export type UpdateStoreSettingsResult =
  | { ok: true }
  | { ok: false; message: string }

export async function updateStoreSettingsFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    tagline: string | null
    description: string | null
    contactEmail: string | null
    supportUrl: string | null
    seoTitle: string | null
    seoDescription: string | null
    whatsappNumber?: string | null
    duplicateWindowMinutes?: number
    analyticsConsentMode: "OPTIONAL" | "REQUIRED"
    deliveryInsideDhakaMinor?: number
    deliveryOutsideDhakaMinor?: number
    freeDeliveryThresholdMinor?: number | null
    codEnabled?: boolean
    codAdvanceType?: "NONE" | "DELIVERY_CHARGE" | "FIXED" | "PERCENT"
    codAdvanceFixedMinor?: number
    codAdvancePercent?: number
    codBkashNumber?: string | null
    codNagadNumber?: string | null
  }
): Promise<UpdateStoreSettingsResult> {
  try {
    const rows = await query<{ store_id: string }>(
      client,
      `update public.store_settings
       set tagline = $3,
           description = $4,
           contact_email = $5,
           support_url = $6,
           seo_title = $7,
           seo_description = $8,
           analytics_consent_mode = $9,
           delivery_inside_dhaka_minor = $10,
           delivery_outside_dhaka_minor = $11,
           free_delivery_threshold_minor = $12,
           cod_enabled = $13,
           cod_advance_type = $14,
           cod_advance_fixed_minor = $15,
           cod_advance_percent = $16,
           cod_bkash_number = $17,
           cod_nagad_number = $18,
           whatsapp_number = $19,
           duplicate_window_minutes = coalesce($20, duplicate_window_minutes)
       where store_id = $1 and workspace_id = $2
       returning store_id`,
      [
        input.storeId,
        input.workspaceId,
        input.tagline,
        input.description,
        input.contactEmail,
        input.supportUrl,
        input.seoTitle,
        input.seoDescription,
        input.analyticsConsentMode,
        input.deliveryInsideDhakaMinor ?? 0,
        input.deliveryOutsideDhakaMinor ?? 0,
        input.freeDeliveryThresholdMinor ?? null,
        input.codEnabled ?? false,
        input.codAdvanceType ?? "NONE",
        input.codAdvanceFixedMinor ?? 0,
        input.codAdvancePercent ?? 0,
        input.codBkashNumber ?? null,
        input.codNagadNumber ?? null,
        input.whatsappNumber ?? null,
        input.duplicateWindowMinutes ?? null,
      ]
    )

    if (rows.length === 0) {
      return { ok: false, message: "Not authorized to update these settings" }
    }

    return { ok: true }
  } catch (error) {
    return { ok: false, message: databaseError(error).message }
  }
}

export type ProductImageRecord = {
  storage_path: string
  byte_size: number
}

export async function listProductImageRecordsFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string
): Promise<ProductImageRecord[]> {
  try {
    const rows = await query<{ storage_path: string; byte_size: unknown }>(
      client,
      `select pi.storage_path, pi.byte_size
       from public.product_images pi
       join public.products pr
         on pr.id = pi.product_id and pr.workspace_id = pi.workspace_id
       where pi.workspace_id = $1 and pr.store_id = $2`,
      [workspaceId, storeId]
    )

    return rows.map((row) => ({
      storage_path: row.storage_path,
      byte_size: toNumberOrNull(row.byte_size) ?? 0,
    }))
  } catch {
    return []
  }
}

export async function workspaceStorageBytesFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<number | null> {
  try {
    const value = await rpcScalar<number | string | bigint>(
      client,
      "workspace_storage_bytes",
      [workspaceId]
    )

    return toNumberOrNull(value)
  } catch {
    return null
  }
}

export type SaveProductResult =
  | { ok: true }
  | { ok: false; code?: string; message: string }

export async function saveProductFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    productData: unknown
    variantsData: unknown[]
    addonsData: unknown[]
    imagesData: unknown[]
  }
): Promise<SaveProductResult> {
  try {
    await rpc(client, "save_product", [
      input.workspaceId,
      input.storeId,
      JSON.stringify(input.productData),
      JSON.stringify(input.variantsData),
      JSON.stringify(input.addonsData),
      JSON.stringify(input.imagesData),
    ])

    return { ok: true }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export async function listProductImagePathsInUseFromDb(
  client: QueryClient,
  workspaceId: string,
  paths: string[]
): Promise<Set<string>> {
  const rows = await query<{ storage_path: string }>(
    client,
    `select storage_path
     from public.product_images
     where workspace_id = $1 and storage_path = any($2::text[])`,
    [workspaceId, paths]
  )

  return new Set(rows.map((row) => row.storage_path))
}
