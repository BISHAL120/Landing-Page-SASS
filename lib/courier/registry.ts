import { pathaoProvider } from "./pathao"
import { redxProvider } from "./redx"
import { steadfastProvider } from "./steadfast"
import {
  COURIER_PROVIDER_KEYS,
  type CourierProvider,
  type CourierProviderKey,
} from "./types"

const PROVIDERS: Record<CourierProviderKey, CourierProvider> = {
  STEADFAST: steadfastProvider,
  PATHAO: pathaoProvider,
  REDX: redxProvider,
}

export const COURIER_PROVIDER_NAMES: Record<CourierProviderKey, string> = {
  STEADFAST: "Steadfast",
  PATHAO: "Pathao",
  REDX: "RedX",
}

export const COURIER_PROVIDER_PREFERENCE: readonly CourierProviderKey[] =
  COURIER_PROVIDER_KEYS

export function getCourierProvider(key: string): CourierProvider | null {
  const normalized = key.trim().toUpperCase() as CourierProviderKey
  return PROVIDERS[normalized] ?? null
}

export function isCourierProviderKey(value: string): value is CourierProviderKey {
  return value.trim().toUpperCase() in PROVIDERS
}

/**
 * Deterministic default provider for a store: the first enabled provider (in
 * COURIER_PROVIDER_KEYS order) that has complete stored credentials. The order
 * screen lets the seller pick explicitly when more than one is enabled.
 */
export function pickEnabledCourierProvider(
  integrations: readonly {
    provider: CourierProviderKey
    enabled: boolean
    hasCredentials: boolean
  }[]
): CourierProviderKey | null {
  for (const key of COURIER_PROVIDER_PREFERENCE) {
    if (
      integrations.some(
        (integration) =>
          integration.provider === key &&
          integration.enabled &&
          integration.hasCredentials
      )
    ) {
      return key
    }
  }

  return null
}

export function courierTrackingUrl(
  providerKey: string,
  trackingCode: string | null,
  consignmentId?: string | null
): string | null {
  const code = trackingCode?.trim()
  const consignment = consignmentId?.trim()
  const key = providerKey.trim().toUpperCase()

  if (key === "STEADFAST") {
    if (!code) return null
    // Steadfast's public tracking path; UNVERIFIED live alongside the API shape.
    return `https://steadfast.com.bd/t/${encodeURIComponent(code)}`
  }

  const identifier = code || consignment
  if (!identifier) return null

  if (key === "PATHAO") {
    // Pathao's public tracking page takes the numeric consignment id;
    // prefer it over a short code when both exist. UNVERIFIED_LIVE.
    const id = consignment || code
    if (!id) return null
    return `https://merchant.pathao.com/tracking?consignment_id=${encodeURIComponent(id)}`
  }

  if (key === "REDX") {
    // RedX's public tracking page; UNVERIFIED_LIVE.
    return `https://redx.com.bd/track-parcel/?trackingId=${encodeURIComponent(identifier)}`
  }

  return null
}

export { steadfastProvider, pathaoProvider, redxProvider }
