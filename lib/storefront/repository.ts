import { rpc, rpcScalar, type QueryClient } from "@/lib/db/query"

export type StorefrontResolveRow = {
  store_id: string | null
  workspace_id: string | null
  store_name: string | null
  store_subdomain: string | null
  store_currency: string | null
  canonical_hostname: string | null
  publication_id: string | null
  document: unknown
  schema_version: number | null
  settings: unknown
  product: unknown
  images: unknown
  variants: unknown
}

export async function resolveStorefrontFromDb(
  client: QueryClient,
  registryHostname: string
): Promise<StorefrontResolveRow | null> {
  const rows = await rpc<StorefrontResolveRow>(
    client,
    "resolve_storefront",
    [registryHostname]
  )

  return rows[0] ?? null
}

export type StorefrontConversionRow = {
  pixel_id: string | null
  consent_mode: string | null
}

export async function resolveStorefrontConversionFromDb(
  client: QueryClient,
  registryHostname: string
): Promise<StorefrontConversionRow | null> {
  const rows = await rpc<StorefrontConversionRow>(
    client,
    "resolve_storefront_conversion",
    [registryHostname]
  )

  return rows[0] ?? null
}

export async function resolveStorefrontConsentFromDb(
  client: QueryClient,
  registryHostname: string
): Promise<string | null> {
  return rpcScalar<string>(client, "resolve_storefront_consent", [
    registryHostname,
  ])
}
