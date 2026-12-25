import {
  query,
  queryOne,
  rpc,
  rpcOne,
  type QueryClient,
} from "@/lib/db/query"
import {
  toIsoString,
  toIsoStringOrNull,
  toNumberOrNull,
} from "@/lib/db/values"

import { decryptConversionToken } from "./crypto"
import type {
  ConversionCredentials,
  ConversionEventName,
  ConversionSend,
  MatchedUserData,
} from "./types"

export type ConversionIntegrationView = {
  enabled: boolean
  pixelId: string | null
  tokenHint: string | null
  hasToken: boolean
  testEventCode: string | null
  lastVerifiedAt: string | null
  lastVerificationStatus: string | null
  lastVerificationError: string | null
}

export type ConversionDeliveryView = {
  id: string
  status: string
  attempts: number
  lastError: string | null
  createdAt: string
  deliveredAt: string | null
}

export type ConversionSettings = {
  integration: ConversionIntegrationView | null
  deliveries: ConversionDeliveryView[]
  error: string | null
}

export type AdminConversionDelivery = {
  id: string
  provider: string
  status: string
  attempts: number
  lastError: string | null
  createdAt: string
  deliveredAt: string | null
  storeId: string
  storeName: string
  workspaceName: string | null
}

export type ConversionDeliveryPage = {
  deliveries: AdminConversionDelivery[]
  total: number
  summary: { pending: number; failed: number; delivered: number }
}

export type ClaimedDelivery = {
  delivery_id: string
  conversion_event_id: string
  workspace_id: string
  store_id: string
  provider: string
  attempts: number
  name: ConversionEventName
  event_id: string
  occurred_at: string
  event_source_url: string | null
  value_minor: number | null
  currency: string | null
  order_id: string | null
}

export type DeliveryInput = {
  credentials: ConversionCredentials
  event: ConversionSend
}

const PLATFORM_DOMAIN = process.env.NEXT_PUBLIC_PLATFORM_DOMAIN || "bikry.store"
const ADMIN_PAGE_SIZE = 25

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function getConversionIntegrationFromDb(
  client: QueryClient,
  storeId: string
): Promise<ConversionSettings> {
  let error: string | null = null
  let row: {
    enabled: boolean
    pixel_id: string | null
    token_hint: string | null
    test_event_code: string | null
    last_verified_at: unknown
    last_verification_status: string | null
    last_verification_error: string | null
  } | null = null
  let deliveries: {
    id: string
    status: string
    attempts: unknown
    last_error: string | null
    created_at: unknown
    delivered_at: unknown
  }[] = []

  try {
    row = await rpcOne(
      client,
      "get_store_conversion_integration",
      [storeId]
    )
  } catch (caught) {
    error = messageOf(caught)
  }

  try {
    deliveries = await query(
      client,
      `select id, status::text as status, attempts, last_error, created_at, delivered_at
       from public.conversion_deliveries
       where store_id = $1
       order by created_at desc
       limit 10`,
      [storeId]
    )
  } catch (caught) {
    if (!error) {
      error = messageOf(caught)
    }
  }

  if (error) {
    console.error("[conversions] could not read the integration:", error)
  }

  return {
    error,
    integration: row
      ? {
          enabled: row.enabled,
          pixelId: row.pixel_id,
          tokenHint: row.token_hint,
          hasToken: row.token_hint !== null,
          testEventCode: row.test_event_code,
          lastVerifiedAt: toIsoStringOrNull(row.last_verified_at),
          lastVerificationStatus: row.last_verification_status,
          lastVerificationError: row.last_verification_error,
        }
      : null,
    deliveries: deliveries.map((delivery) => ({
      id: delivery.id,
      status: delivery.status,
      attempts: toNumberOrNull(delivery.attempts) ?? 0,
      lastError: delivery.last_error,
      createdAt: toIsoString(delivery.created_at),
      deliveredAt: toIsoStringOrNull(delivery.delivered_at),
    })),
  }
}

export async function saveStoreConversionIntegrationFromDb(
  client: QueryClient,
  input: {
    storeId: string
    pixelId: string
    testEventCode: string
    enabled: boolean
    replaceToken: boolean
    tokenCiphertext?: string
    tokenHint?: string
  }
): Promise<void> {
  await rpc(client, "save_store_conversion_integration", [
    input.storeId,
    input.pixelId,
    input.testEventCode,
    input.enabled,
    input.replaceToken,
    input.tokenCiphertext ?? null,
    input.tokenHint ?? null,
  ])
}

export async function removeStoreConversionIntegrationFromDb(
  client: QueryClient,
  storeId: string
): Promise<void> {
  await rpc(client, "remove_store_conversion_integration", [storeId])
}

export async function getConversionIntegrationSecretFromDb(
  client: QueryClient,
  storeId: string
): Promise<{
  pixel_id: string | null
  token_ciphertext: string | null
  test_event_code: string | null
} | null> {
  return rpcOne(
    client,
    "conversion_integration_secret",
    [storeId]
  )
}

export async function markStoreConversionIntegrationVerifiedFromDb(
  client: QueryClient,
  input: { storeId: string; ok: boolean; error?: string }
): Promise<void> {
  await rpc(client, "mark_store_conversion_integration_verified", [
    input.storeId,
    input.ok,
    input.error ?? null,
  ])
}

export async function listConversionDeliveriesFromDb(
  client: QueryClient,
  input: { status?: string; offset?: number }
): Promise<ConversionDeliveryPage> {
  const offset = input.offset ?? 0
  const empty: ConversionDeliveryPage = {
    deliveries: [],
    total: 0,
    summary: { pending: 0, failed: 0, delivered: 0 },
  }

  try {
    const rows = await query<{
      id: string
      provider: string
      status: string
      attempts: unknown
      last_error: string | null
      created_at: unknown
      delivered_at: unknown
      store_id: string
      store_name: string | null
      workspace_name: string | null
    }>(
      client,
      `select d.id, d.provider, d.status::text as status, d.attempts,
              d.last_error, d.created_at, d.delivered_at, d.store_id,
              s.name as store_name, w.name as workspace_name
       from public.conversion_deliveries d
       left join public.stores s on s.id = d.store_id
       left join public.workspaces w on w.id = s.workspace_id
       where ($1::text is null or d.status::text = $1)
       order by d.created_at desc
       limit $2 offset $3`,
      [input.status ?? null, ADMIN_PAGE_SIZE, offset]
    )

    const totalRow = await queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.conversion_deliveries
       where ($1::text is null or status::text = $1)`,
      [input.status ?? null]
    )

    const summaryRows = await query<{ status: string; c: unknown }>(
      client,
      `select status::text as status, count(*)::int as c
       from public.conversion_deliveries
       group by status`
    )

    const summary = { pending: 0, failed: 0, delivered: 0 }
    for (const row of summaryRows) {
      const count = toNumberOrNull(row.c) ?? 0
      if (row.status === "PENDING") summary.pending = count
      if (row.status === "FAILED") summary.failed = count
      if (row.status === "DELIVERED") summary.delivered = count
    }

    return {
      deliveries: rows.map((row) => ({
        id: row.id,
        provider: row.provider,
        status: row.status,
        attempts: toNumberOrNull(row.attempts) ?? 0,
        lastError: row.last_error,
        createdAt: toIsoString(row.created_at),
        deliveredAt: toIsoStringOrNull(row.delivered_at),
        storeId: row.store_id,
        storeName: row.store_name ?? "Unknown store",
        workspaceName: row.workspace_name ?? null,
      })),
      total: toNumberOrNull(totalRow?.c) ?? 0,
      summary,
    }
  } catch (error) {
    console.error("[conversions] could not list deliveries:", messageOf(error))
    return empty
  }
}

export async function requeueConversionDeliveryFromDb(
  client: QueryClient,
  input: { deliveryId: string; reason: string }
): Promise<void> {
  await rpc(client, "requeue_conversion_delivery", [
    input.deliveryId,
    input.reason,
  ])
}

export async function claimDeliveriesFromDb(
  client: QueryClient,
  limit = 20
): Promise<ClaimedDelivery[]> {
  try {
    return await rpc<ClaimedDelivery>(client, "claim_conversion_deliveries", [
      limit,
    ])
  } catch (error) {
    console.error("[conversions] could not claim deliveries:", messageOf(error))
    return []
  }
}

export async function settleDeliveryFromDb(
  client: QueryClient,
  deliveryId: string,
  delivered: boolean,
  error?: string,
  response?: unknown
): Promise<void> {
  try {
    await rpc(client, "settle_conversion_delivery", [
      deliveryId,
      delivered,
      delivered ? null : (error ?? null),
      response ?? null,
    ])
  } catch (caught) {
    console.error(
      `[conversions] could not settle delivery ${deliveryId}:`,
      messageOf(caught)
    )
  }
}

async function safeQueryOne<T>(
  client: QueryClient,
  text: string,
  params: unknown[]
): Promise<T | null> {
  try {
    return await queryOne<T>(client, text, params)
  } catch {
    return null
  }
}

async function storeSourceUrl(
  client: QueryClient,
  storeId: string
): Promise<string | null> {
  const domain = await safeQueryOne<{ hostname: string }>(
    client,
    `select hostname from public.domains
     where store_id = $1 and is_canonical = true
     limit 1`,
    [storeId]
  )

  if (domain?.hostname) {
    return `https://${domain.hostname}/`
  }

  const store = await safeQueryOne<{ subdomain: string }>(
    client,
    `select subdomain from public.stores where id = $1 limit 1`,
    [storeId]
  )

  return store?.subdomain
    ? `https://${store.subdomain}.${PLATFORM_DOMAIN}/`
    : null
}

async function loadUserData(
  client: QueryClient,
  orderId: string | null
): Promise<MatchedUserData> {
  if (!orderId) {
    return {}
  }

  const order = await safeQueryOne<{
    customer_email: string | null
    customer_name: string | null
    customer_phone: string | null
    customer_id: string | null
  }>(
    client,
    `select customer_email, customer_name, customer_phone, customer_id
     from public.orders
     where id = $1
     limit 1`,
    [orderId]
  )

  if (!order) {
    return {}
  }

  const parts = (order.customer_name ?? "").trim().split(/\s+/).filter(Boolean)

  return {
    email: order.customer_email,
    phone: order.customer_phone,
    firstName: parts[0] ?? null,
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : null,
    externalId: order.customer_id,
  }
}

export async function loadDeliveryInput(
  client: QueryClient,
  delivery: ClaimedDelivery
): Promise<{ ok: true; input: DeliveryInput } | { ok: false; error: string }> {
  let secret: Awaited<ReturnType<typeof getConversionIntegrationSecretFromDb>>

  try {
    secret = await getConversionIntegrationSecretFromDb(
      client,
      delivery.store_id
    )
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }

  if (!secret?.pixel_id || !secret.token_ciphertext) {
    return {
      ok: false,
      error: "Conversion tracking is not configured for this store",
    }
  }

  let token: string

  try {
    token = await decryptConversionToken(secret.token_ciphertext)
  } catch (decryptError) {
    return {
      ok: false,
      error:
        decryptError instanceof Error
          ? decryptError.message
          : "The stored token could not be read",
    }
  }

  const [userData, sourceUrl] = await Promise.all([
    loadUserData(client, delivery.order_id),
    delivery.event_source_url
      ? Promise.resolve(delivery.event_source_url)
      : storeSourceUrl(client, delivery.store_id),
  ])

  return {
    ok: true,
    input: {
      credentials: {
        pixelId: secret.pixel_id,
        token,
        testEventCode: secret.test_event_code ?? null,
      },
      event: {
        eventId: delivery.event_id,
        name: delivery.name,
        occurredAt: new Date(delivery.occurred_at),
        sourceUrl,
        valueMinor: delivery.value_minor,
        currency: delivery.currency,
        orderId: delivery.order_id,
        userData,
      },
    },
  }
}
