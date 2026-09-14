import { createClient } from "@/lib/supabase/server"

/**
 * The dashboard's read of a store's conversion tracking.
 *
 * Reads as the caller, so Row Level Security decides what is visible; the token
 * column is not granted to `authenticated` at all, which is why `has_token` is
 * inferred from the hint rather than from the ciphertext.
 */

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
  /**
   * Set when a read failed.
   *
   * Carried rather than swallowed: a failed read and a store that has never been
   * configured both produce no integration, and a merchant told "not configured"
   * by a broken query would re-enter a token they already have.
   */
  error: string | null
}

export async function getConversionIntegration(
  storeId: string
): Promise<ConversionSettings> {
  const supabase = await createClient()

  const [integrationResult, deliveryResult] = await Promise.all([
    supabase
      .from("store_conversion_integrations")
      .select(
        "enabled, pixel_id, token_hint, test_event_code, last_verified_at, last_verification_status, last_verification_error"
      )
      .eq("store_id", storeId)
      .eq("provider", "META")
      .maybeSingle(),
    supabase
      .from("conversion_deliveries")
      .select("id, status, attempts, last_error, created_at, delivered_at")
      .eq("store_id", storeId)
      .order("created_at", { ascending: false })
      .limit(10),
  ])

  const row = integrationResult.data

  const error =
    integrationResult.error?.message ?? deliveryResult.error?.message ?? null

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
          // The hint is written whenever a token is stored, so it is the signal
          // that one exists without reading the ciphertext.
          hasToken: row.token_hint !== null,
          testEventCode: row.test_event_code,
          lastVerifiedAt: row.last_verified_at,
          lastVerificationStatus: row.last_verification_status,
          lastVerificationError: row.last_verification_error,
        }
      : null,
    deliveries: (deliveryResult.data ?? []).map((delivery) => ({
      id: delivery.id,
      status: delivery.status,
      attempts: delivery.attempts,
      lastError: delivery.last_error,
      createdAt: delivery.created_at,
      deliveredAt: delivery.delivered_at,
    })),
  }
}
