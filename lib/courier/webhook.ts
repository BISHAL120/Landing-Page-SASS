import { createHash } from "node:crypto"

import { constantTimeEquals } from "@/lib/observability/secret"

import {
  findCourierShipmentByProviderRefFromDb,
  insertCourierAuditFromDb,
  markCourierWebhookProcessedFromDb,
  recordCourierWebhookEventFromDb,
  updateCourierShipmentStatusFromDb,
} from "./repository"
import { mapProviderStatus } from "./status"
import type {
  CourierProviderKey,
  CourierStatus,
  CourierTransactionRunner,
} from "./types"

export type NormalizedCourierWebhook = {
  provider: CourierProviderKey
  eventId: string | null
  consignmentId: string | null
  trackingCode: string | null
  invoice: string | null
  providerStatus: string | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function field(
  records: Array<Record<string, unknown> | null>,
  keys: readonly string[]
): string | null {
  for (const record of records) {
    if (!record) continue

    for (const key of keys) {
      const value = record[key]

      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim()
      }

      if (typeof value === "number" && Number.isFinite(value)) {
        return String(value)
      }
    }
  }

  return null
}

function statusField(records: Array<Record<string, unknown> | null>): string | null {
  for (const record of records) {
    if (!record) continue

    for (const key of [
      "order_status",
      "parcel_status",
      "delivery_status",
      "consignment_status",
      "status",
      "deliveryStatus",
      "orderStatus",
      "parcelStatus",
    ]) {
      const value = record[key]

      if (
        typeof value === "string" &&
        value.trim().length > 0 &&
        !/^\d+$/.test(value.trim())
      ) {
        return value.trim()
      }
    }
  }

  return null
}

export function normalizeCourierWebhookPayload(
  provider: CourierProviderKey,
  body: unknown
): NormalizedCourierWebhook {
  const root = asRecord(body)
  if (!root) {
    throw new Error("The webhook body must be a JSON object.")
  }

  const nested =
    asRecord(root.consignment) ??
    asRecord(root.data) ??
    asRecord(root.order) ??
    asRecord(root.parcel)
  const records = [nested, root]

  return {
    provider,
    eventId: field(records, ["event_id", "eventId", "webhook_id", "webhookId"]),
    consignmentId: field(records, [
      "consignment_id",
      "consignmentId",
      "cid",
      "tracking_id",
      "trackingId",
    ]),
    trackingCode: field(records, [
      "tracking_code",
      "trackingCode",
      "short_code",
      "shortCode",
      "tracking_id",
      "trackingId",
    ]),
    invoice: field(records, [
      "invoice",
      "invoice_id",
      "invoiceId",
      "merchant_order_id",
      "merchantOrderId",
      "merchant_invoice_id",
      "merchantInvoiceId",
    ]),
    providerStatus: statusField(records),
  }
}

export function webhookDedupeKey(
  provider: CourierProviderKey,
  normalized: NormalizedCourierWebhook,
  rawBody: string
): string {
  if (normalized.eventId) {
    return `event:${provider}:${normalized.eventId}`.slice(0, 256)
  }

  return createHash("sha256")
    .update(`${provider}:${rawBody}`, "utf8")
    .digest("hex")
}

export type WebhookAuthResult =
  | { ok: true }
  | { ok: false; configured: false }
  | { ok: false; configured: true }

/**
 * Verifies the shared webhook token.
 *
 * Steadfast's webhook signing scheme is unverified live, so the receiver uses
 * an operator-configured shared secret that can be supplied as a query token
 * (`?token=`/`?secret=`) or header (`x-courier-webhook-secret` /
 * `x-webhook-secret` / `Authorization: Bearer`). Unset means closed, not open.
 */
export function verifyCourierWebhookRequest(input: {
  headers: Headers
  url: string
}): WebhookAuthResult {
  const secret = process.env.COURIER_WEBHOOK_SECRET?.trim()

  if (!secret) {
    return { ok: false, configured: false }
  }

  const candidates: string[] = [
    input.headers.get("x-courier-webhook-secret") ?? "",
    input.headers.get("x-webhook-secret") ?? "",
  ]

  const authorization = input.headers.get("authorization") ?? ""
  if (authorization.toLowerCase().startsWith("bearer ")) {
    candidates.push(authorization.slice(7).trim())
  }

  try {
    const url = new URL(input.url)
    candidates.push(
      url.searchParams.get("token") ?? "",
      url.searchParams.get("secret") ?? ""
    )
  } catch {
    // A malformed URL simply contributes no query candidates.
  }

  return candidates.some((candidate) => constantTimeEquals(secret, candidate))
    ? { ok: true }
    : { ok: false, configured: true }
}

export type WebhookProcessResult =
  | {
      ok: true
      duplicate: boolean
      matched: boolean
      changed: boolean
      status: CourierStatus | null
    }
  | { ok: false; code: "INVALID_PAYLOAD"; error: string }

export async function processCourierWebhook(
  input: {
    provider: CourierProviderKey
    rawBody: string
    body: unknown
  },
  deps: { run: CourierTransactionRunner }
): Promise<WebhookProcessResult> {
  let normalized: NormalizedCourierWebhook

  try {
    normalized = normalizeCourierWebhookPayload(input.provider, input.body)
  } catch (error) {
    return {
      ok: false,
      code: "INVALID_PAYLOAD",
      error: error instanceof Error ? error.message : "Invalid webhook payload.",
    }
  }

  if (
    !normalized.consignmentId &&
    !normalized.trackingCode &&
    !normalized.invoice
  ) {
    return {
      ok: false,
      code: "INVALID_PAYLOAD",
      error:
        "The webhook payload does not identify a consignment, tracking code, or invoice.",
    }
  }

  const dedupeKey = webhookDedupeKey(input.provider, normalized, input.rawBody)

  return deps.run({ actor: "service" }, async (client) => {
    const shipment = await findCourierShipmentByProviderRefFromDb(
      client,
      input.provider,
      {
        consignmentId: normalized.consignmentId,
        trackingCode: normalized.trackingCode,
        invoice: normalized.invoice,
      }
    )

    const recorded = await recordCourierWebhookEventFromDb(client, {
      workspaceId: shipment?.workspaceId ?? null,
      provider: input.provider,
      dedupeKey,
      consignmentId: normalized.consignmentId ?? shipment?.consignmentId ?? null,
      trackingCode: normalized.trackingCode ?? shipment?.trackingCode ?? null,
      providerStatus: normalized.providerStatus,
    })

    if (!recorded.inserted) {
      return {
        ok: true as const,
        duplicate: true,
        matched: Boolean(shipment),
        changed: false,
        status: shipment?.status ?? null,
      }
    }

    if (!shipment) {
      if (recorded.id) {
        await markCourierWebhookProcessedFromDb(client, recorded.id)
      }

      return {
        ok: true as const,
        duplicate: false,
        matched: false,
        changed: false,
        status: null,
      }
    }

    const previousStatus = shipment.status
    const mapped = mapProviderStatus(normalized.providerStatus)

    const updated = await updateCourierShipmentStatusFromDb(client, {
      workspaceId: shipment.workspaceId,
      shipmentId: shipment.id,
      status: mapped,
      providerStatus: normalized.providerStatus,
    })

    const nextStatus = updated?.status ?? previousStatus
    const changed = mapped !== null && nextStatus !== previousStatus

    await insertCourierAuditFromDb(client, {
      workspaceId: shipment.workspaceId,
      actorId: null,
      action: "courier.webhook_processed",
      storeId: shipment.storeId,
      orderId: shipment.orderId,
      consignmentId: shipment.id,
      details: {
        provider: input.provider,
        previousStatus,
        status: nextStatus,
        providerStatus: normalized.providerStatus,
        changed,
        source: "webhook",
      },
    })

    if (recorded.id) {
      await markCourierWebhookProcessedFromDb(client, recorded.id)
    }

    return {
      ok: true as const,
      duplicate: false,
      matched: true,
      changed,
      status: nextStatus,
    }
  })
}
