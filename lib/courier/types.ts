import type { QueryClient } from "@/lib/db/query"

export type CourierProviderKey = "STEADFAST" | "PATHAO" | "REDX"

export const COURIER_PROVIDER_KEYS: readonly CourierProviderKey[] = [
  "STEADFAST",
  "PATHAO",
  "REDX",
]

export type CourierStatus =
  | "PENDING"
  | "BOOKED"
  | "FAILED"
  | "IN_TRANSIT"
  | "DELIVERED"
  | "PARTIAL_DELIVERED"
  | "RETURNED"
  | "ON_HOLD"
  | "CANCELLED"

export const COURIER_STATUSES: readonly CourierStatus[] = [
  "PENDING",
  "BOOKED",
  "FAILED",
  "IN_TRANSIT",
  "DELIVERED",
  "PARTIAL_DELIVERED",
  "RETURNED",
  "ON_HOLD",
  "CANCELLED",
]

export const COURIER_STATUS_LABELS: Record<CourierStatus, string> = {
  PENDING: "Booking",
  BOOKED: "Booked",
  FAILED: "Booking failed",
  IN_TRANSIT: "In transit",
  DELIVERED: "Delivered",
  PARTIAL_DELIVERED: "Partially delivered",
  RETURNED: "Returned",
  ON_HOLD: "On hold",
  CANCELLED: "Cancelled",
}

/**
 * A booking left PENDING past this window is treated as abandoned (e.g. the
 * server died between reserving the row and recording the outcome) and can be
 * retried. Mirrors the 5-minute takeover in beginCourierBookingFromDb.
 */
export const COURIER_BOOKING_STALE_MS = 5 * 60 * 1000

export function isCourierShipmentRetryable(
  shipment: { status: CourierStatus; updatedAt: string },
  now: number = Date.now()
): boolean {
  if (shipment.status === "FAILED") return true
  if (shipment.status !== "PENDING") return false

  const updatedAt = Date.parse(shipment.updatedAt)

  return Number.isFinite(updatedAt) && now - updatedAt >= COURIER_BOOKING_STALE_MS
}

export type CourierCredentials = {
  apiKey: string
  secretKey: string
  /** Pathao merchant login; only required by the Pathao token exchange. */
  username?: string
  password?: string
}

export type CourierPickup = {
  pickupStoreId: string | null
  pickupAddress: string | null
  pickupPhone: string | null
}

export type CourierRecipient = {
  name: string
  phone: string
  address: string
}

export type CourierCreateOrderInput = {
  /** Our stable order reference sent to the provider. */
  invoice: string
  recipient: CourierRecipient
  /** Amount to collect on delivery, in minor units (BDT poisha). */
  codAmountMinor: number
  currency: string
  note?: string | null
  itemDescription?: string | null
  pickup?: CourierPickup | null
}

export type CourierConsignment = {
  consignmentId: string
  trackingCode: string | null
  invoice: string | null
  status: CourierStatus | null
  providerStatus: string | null
}

export type CourierBulkItemResult =
  | { ok: true; invoice: string; consignment: CourierConsignment }
  | { ok: false; invoice: string | null; error: string }

export type CourierStatusResult = {
  consignmentId: string | null
  trackingCode: string | null
  invoice: string | null
  status: CourierStatus | null
  providerStatus: string | null
}

export type CourierBalance = {
  currentBalance: number
}

export type CourierStatusLookup = {
  consignmentId?: string | null
  trackingCode?: string | null
}

/**
 * Provider contract shared by Steadfast, Pathao and RedX.
 *
 * `liveVerified` is false for all three: each client follows the provider's
 * documented request/response shape, but none has been exercised against a
 * live merchant account in this repo. Their API shapes are labelled
 * UNVERIFIED_LIVE in the provider modules and covered by mocked HTTP tests
 * only. `implemented` means the adapter and its mocked contract tests exist.
 */
export interface CourierProvider {
  readonly key: CourierProviderKey
  readonly label: string
  readonly implemented: boolean
  readonly liveVerified: boolean
  createOrder(
    credentials: CourierCredentials,
    input: CourierCreateOrderInput
  ): Promise<CourierConsignment>
  createBulkOrders(
    credentials: CourierCredentials,
    inputs: CourierCreateOrderInput[]
  ): Promise<CourierBulkItemResult[]>
  getStatus(
    credentials: CourierCredentials,
    lookup: CourierStatusLookup
  ): Promise<CourierStatusResult>
  getBalance(credentials: CourierCredentials): Promise<CourierBalance>
}

export type CourierTransactionContext = {
  workspaceId?: string
  userId?: string
  actor?: "user" | "service" | "public"
}

/**
 * Runs `fn` in a transaction with the given actor/tenant claims.
 *
 * Production wires this to `withTenantTransaction`; unit tests wire it to the
 * PGlite harness so the booking state machine runs against the real migration
 * and RLS policies without Neon.
 */
export type CourierTransactionRunner = <T>(
  context: CourierTransactionContext,
  fn: (client: QueryClient) => Promise<T>
) => Promise<T>
