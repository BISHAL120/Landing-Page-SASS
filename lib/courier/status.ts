import type { CourierStatus } from "./types"

export class CourierProviderError extends Error {
  status?: number
  retryable: boolean

  constructor(message: string, options: { status?: number; retryable: boolean }) {
    super(message)
    this.name = "CourierProviderError"
    this.status = options.status
    this.retryable = options.retryable
  }
}

/**
 * Shared provider-status normalisation for Steadfast, Pathao and RedX.
 *
 * The three portals name the same delivery lifecycle differently ("in_review",
 * "Pickup Requested", "Ready To Pick"; "return_to_merchant", "Returned To
 * Merchant"). Status strings are only ever displayed/matched after this map, so
 * an unknown provider status stays null (no accidental status regression).
 */
export function mapProviderStatus(raw: string | null | undefined): CourierStatus | null {
  if (!raw) return null

  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, "_")

  if (
    [
      "in_review",
      "pending",
      "booked",
      "created",
      "review",
      "order_created",
      "order_placed",
      "confirmed",
      "pickup_requested",
      "pickup_pending",
      "waiting_for_pickup",
      "assigned_for_pickup",
      "ready_to_pick",
      "ready_for_pickup",
      "ready_for_delivery",
    ].includes(normalized)
  ) {
    return "BOOKED"
  }

  if (
    [
      "in_transit",
      "picked",
      "pickup",
      "picked_up",
      "out_for_delivery",
      "out_for_delivery_to_customer",
      "dispatched",
      "on_the_way",
      "on_way",
      "in_delivery",
      "delivery_in_progress",
    ].includes(normalized)
  ) {
    return "IN_TRANSIT"
  }

  if (["delivered", "delivered_approval_pending", "completed"].includes(normalized)) {
    return "DELIVERED"
  }

  if (["partial_delivered", "partially_delivered"].includes(normalized)) {
    return "PARTIAL_DELIVERED"
  }

  if (
    [
      "returned",
      "return",
      "return_to_merchant",
      "returned_to_merchant",
      "returned_to_origin",
      "return_in_transit",
      "returned_to_seller",
    ].includes(normalized)
  ) {
    return "RETURNED"
  }

  if (["hold", "on_hold", "hold_delivery", "on_hold_delivery"].includes(normalized)) {
    return "ON_HOLD"
  }

  if (["cancelled", "canceled", "cancel", "cancelled_by_merchant", "cancel_requested"].includes(normalized)) {
    return "CANCELLED"
  }

  if (
    [
      "failed",
      "rejected",
      "delivery_failed",
      "pickup_failed",
      "return_failed",
      "lost",
      "damaged",
    ].includes(normalized)
  ) {
    return "FAILED"
  }

  return null
}
