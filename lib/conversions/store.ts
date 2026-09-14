/**
 * Service-role data access for conversion delivery.
 *
 * Everything here runs with the service role, because the delivery worker has
 * no user behind it: it is a queue consumer finishing work a verified payment
 * started. The functions it calls are the boundary - `conversion_integration_secret`
 * is the only reader of the token, and it is granted to no client role.
 */

import type { SupabaseClient } from "@supabase/supabase-js"

import type { Database } from "../supabase/types"
import { decryptConversionToken } from "./crypto"
import type {
  ConversionCredentials,
  ConversionEventName,
  ConversionSend,
  MatchedUserData,
} from "./types"

export type ConversionsClient = SupabaseClient<Database>

/** One row as `claim_conversion_deliveries` returns it. */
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

/** The fallback host for a store whose canonical domain cannot be read. */
const PLATFORM_DOMAIN = process.env.NEXT_PUBLIC_PLATFORM_DOMAIN || "bikry.store"

/** Claims a batch of due deliveries, taking the lease the function manages. */
export async function claimDeliveries(
  client: ConversionsClient,
  limit = 20
): Promise<ClaimedDelivery[]> {
  const { data, error } = await client.rpc("claim_conversion_deliveries", {
    p_limit: limit,
  })

  if (error) {
    console.error("[conversions] could not claim deliveries:", error.message)
    return []
  }

  return (data ?? []) as ClaimedDelivery[]
}

/** Records the outcome of one attempt against its delivery row. */
export async function settleDelivery(
  client: ConversionsClient,
  deliveryId: string,
  delivered: boolean,
  error?: string,
  response?: unknown
): Promise<void> {
  const { error: settleError } = await client.rpc("settle_conversion_delivery", {
    p_delivery_id: deliveryId,
    p_delivered: delivered,
    p_error: delivered ? undefined : error,
    p_response: (response ?? undefined) as never,
  })

  if (settleError) {
    // The lease will bring the row back, so this is a delay rather than a loss.
    console.error(
      `[conversions] could not settle delivery ${deliveryId}:`,
      settleError.message
    )
  }
}

/**
 * The store's canonical address, from the domains registry.
 *
 * Trusted server state, not the shopper's Host header: `event_source_url` is
 * sent to the provider, and a forged host would let a shopper attribute a
 * conversion to a site they do not own.
 */
async function storeSourceUrl(
  client: ConversionsClient,
  storeId: string
): Promise<string | null> {
  const { data: domain } = await client
    .from("domains")
    .select("hostname")
    .eq("store_id", storeId)
    .eq("is_canonical", true)
    .maybeSingle()

  if (domain?.hostname) {
    return `https://${domain.hostname}/`
  }

  const { data: store } = await client
    .from("stores")
    .select("subdomain")
    .eq("id", storeId)
    .maybeSingle()

  return store?.subdomain ? `https://${store.subdomain}.${PLATFORM_DOMAIN}/` : null
}

/**
 * The matching data, read from the order at send time.
 *
 * Deliberately not stored on the event: the raw contact details stay in the
 * order, and the normalized-and-hashed form exists only for the duration of
 * this request.
 */
async function loadUserData(
  client: ConversionsClient,
  orderId: string | null
): Promise<MatchedUserData> {
  if (!orderId) {
    return {}
  }

  const { data: order } = await client
    .from("orders")
    .select("customer_email, customer_name, customer_phone, customer_id")
    .eq("id", orderId)
    .maybeSingle()

  if (!order) {
    return {}
  }

  const parts = (order.customer_name ?? "").trim().split(/\s+/).filter(Boolean)

  return {
    email: order.customer_email,
    phone: order.customer_phone,
    firstName: parts[0] ?? null,
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : null,
    // A stable per-store identifier, so repeat buyers match across orders
    // without relying on an email that may change.
    externalId: order.customer_id,
  }
}

export type DeliveryInput = {
  credentials: ConversionCredentials
  event: ConversionSend
}

/**
 * Everything one delivery needs, or the reason it cannot proceed.
 *
 * A missing integration, a missing key or an unreadable token are all reported
 * as failures with their own words, so the merchant's delivery log says what is
 * wrong rather than showing a generic error.
 */
export async function loadDeliveryInput(
  client: ConversionsClient,
  delivery: ClaimedDelivery
): Promise<{ ok: true; input: DeliveryInput } | { ok: false; error: string }> {
  const { data: secrets, error } = await client.rpc("conversion_integration_secret", {
    target_store_id: delivery.store_id,
  })

  if (error) {
    return { ok: false, error: error.message }
  }

  const secret = (secrets ?? [])[0]

  if (!secret?.pixel_id || !secret.token_ciphertext) {
    return { ok: false, error: "Conversion tracking is not configured for this store" }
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
