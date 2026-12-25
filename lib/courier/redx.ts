import { CourierProviderError, mapProviderStatus } from "./status"
import type {
  CourierBalance,
  CourierBulkItemResult,
  CourierConsignment,
  CourierCreateOrderInput,
  CourierCredentials,
  CourierProvider,
  CourierStatus,
  CourierStatusLookup,
  CourierStatusResult,
} from "./types"

/**
 * RedX Courier client.
 *
 * LIVE VERIFICATION: UNVERIFIED_LIVE. The request/response shapes below follow
 * RedX's documented merchant API (`API-ACCESS-TOKEN` header, `POST
 * /parcel/v1.0/parcels`, `GET /parcel/v1.0/parcels/{tracking_id}`, balance at
 * `GET /merchant/v1.0/balance`). They have NOT been exercised against a live
 * merchant account here; response parsing stays tolerant because portal
 * versions differ. Treat every field as needing confirmation with a real parcel
 * before relying on it.
 *
 * RedX authenticates with a single static API access token; credentials and
 * tokens are never included in error messages.
 */

export const REDX_KEY = "REDX" as const
export const REDX_LIVE_STATUS = "UNVERIFIED_LIVE" as const
export const REDX_DEFAULT_BASE_URL = "https://openapi.redx.com.bd"

const REQUEST_TIMEOUT_MS = 15_000

function redxBaseUrl(): string {
  const configured = process.env.REDX_API_BASE_URL?.trim()
  return (configured || REDX_DEFAULT_BASE_URL).replace(/\/+$/, "")
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function pickString(
  record: Record<string, unknown> | null,
  keys: readonly string[]
): string | null {
  if (!record) return null

  for (const key of keys) {
    const value = record[key]

    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim()
    }

    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value)
    }
  }

  return null
}

function pickProviderStatus(
  record: Record<string, unknown> | null
): string | null {
  if (!record) return null

  for (const key of [
    "parcel_status",
    "delivery_status",
    "deliveryStatus",
    "status",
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

  return null
}

function providerMessageFrom(body: unknown, fallback: string): string {
  const record = asRecord(body)

  if (record) {
    const direct = pickString(record, ["message", "error", "detail", "error_description"])
    if (direct) return direct

    const errors = record.errors
    if (typeof errors === "string" && errors.trim()) return errors.trim()
    if (Array.isArray(errors)) {
      const parts = errors
        .map((entry) =>
          typeof entry === "string"
            ? entry
            : pickString(asRecord(entry), ["message", "error"])
        )
        .filter((entry): entry is string => Boolean(entry))
      if (parts.length > 0) return parts.join("; ")
    }
  }

  return fallback
}

function numericStatus(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && /^\d{3}$/.test(value.trim())) {
    return Number(value.trim())
  }
  return null
}

function isFailureEnvelope(
  body: unknown
): { status: number; message: string } | null {
  const record = asRecord(body)
  if (!record) return null

  const status = numericStatus(record.status) ?? numericStatus(record.code)
  const failed =
    record.success === false ||
    (typeof record.type === "string" && record.type.toLowerCase() === "error") ||
    (status !== null && status >= 400)

  if (!failed) return null

  const resolved = status ?? 400
  return {
    status: resolved,
    message: providerMessageFrom(body, `RedX returned status ${resolved}`),
  }
}

function requireRedxToken(credentials: CourierCredentials): string {
  const token = credentials.apiKey?.trim() ?? ""

  if (!token) {
    throw new CourierProviderError(
      "A RedX API access token is required.",
      { retryable: false }
    )
  }

  return token
}

async function redxRequest(
  credentials: CourierCredentials,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown }
): Promise<unknown> {
  const token = requireRedxToken(credentials)
  const headers = new Headers({
    "Content-Type": "application/json",
    Accept: "application/json",
    "API-ACCESS-TOKEN": token,
  })

  let response: Response

  try {
    response = await fetch(`${redxBaseUrl()}${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    // Never echo credentials, headers or the access token.
    throw new CourierProviderError(
      `Could not reach RedX: ${error instanceof Error ? error.message : "network error"}`,
      { retryable: true }
    )
  }

  const text = await response.text()
  let body: unknown = null

  if (text.trim().length > 0) {
    try {
      body = JSON.parse(text) as unknown
    } catch {
      body = null
    }
  }

  if (!response.ok) {
    const retryable =
      response.status >= 500 || response.status === 429 || response.status === 408
    throw new CourierProviderError(
      `RedX API error (${response.status}): ${providerMessageFrom(body, response.statusText || "request failed")}`,
      { status: response.status, retryable }
    )
  }

  const envelopeFailure = isFailureEnvelope(body)
  if (envelopeFailure) {
    const retryable =
      envelopeFailure.status >= 500 || envelopeFailure.status === 429
    throw new CourierProviderError(
      `RedX API error (${envelopeFailure.status}): ${envelopeFailure.message}`,
      { status: envelopeFailure.status, retryable }
    )
  }

  return body
}

export function buildRedxOrderPayload(
  input: CourierCreateOrderInput
): Record<string, unknown> {
  if (input.currency.trim().toUpperCase() !== "BDT") {
    throw new Error("RedX only collects Bangladesh Taka (BDT).")
  }

  if (!input.invoice.trim()) {
    throw new Error("An invoice reference is required.")
  }

  if (!Number.isFinite(input.codAmountMinor) || input.codAmountMinor < 0) {
    throw new Error("COD amount must be a non-negative number.")
  }

  const recipientName = input.recipient.name.trim()
  const recipientPhone = input.recipient.phone.trim()
  const recipientAddress = input.recipient.address.trim()

  if (!recipientName) throw new Error("A recipient name is required.")
  if (!recipientPhone) throw new Error("A recipient phone number is required.")
  if (!recipientAddress) throw new Error("A recipient address is required.")

  const pickupStoreId = input.pickup?.pickupStoreId?.trim()
  if (!pickupStoreId) {
    throw new Error("A RedX pickup store id is required.")
  }
  if (!/^\d+$/.test(pickupStoreId)) {
    throw new Error("The RedX pickup store id must be numeric.")
  }

  // RedX's documented money fields are in Taka, not minor units.
  const codTaka = input.codAmountMinor / 100

  const payload: Record<string, unknown> = {
    customer_name: recipientName,
    customer_phone: recipientPhone,
    customer_address: recipientAddress,
    merchant_invoice_id: input.invoice.trim(),
    cash_collection_amount: codTaka,
    value: codTaka,
    pickup_store_id: Number(pickupStoreId),
    // Documented default parcel weight in grams; unverified live.
    parcel_weight: 500,
  }

  const note = input.note?.trim()
  if (note) payload.instruction = note

  const description = input.itemDescription?.trim()
  if (description) {
    payload.parcel_details_json = [
      { name: description, quantity: 1, value: codTaka },
    ]
  }

  return payload
}

function consignmentFromBody(
  body: unknown,
  fallbackInvoice: string | null,
  fallbackStatus: CourierStatus | null
): CourierConsignment {
  const root = asRecord(body)
  const nested =
    asRecord(root?.data) ??
    asRecord(root?.parcel) ??
    asRecord(root?.consignment) ??
    root

  const trackingId =
    pickString(nested, [
      "tracking_id",
      "trackingId",
      "consignment_id",
      "consignmentId",
      "id",
    ]) ??
    pickString(root, [
      "tracking_id",
      "trackingId",
      "consignment_id",
      "consignmentId",
      "id",
    ])

  if (!trackingId) {
    throw new CourierProviderError("RedX did not return a tracking id.", {
      retryable: false,
    })
  }

  const providerStatus =
    pickProviderStatus(nested) ?? pickProviderStatus(root)
  const mapped = mapProviderStatus(providerStatus)

  const shortCode =
    pickString(nested, ["short_code", "shortCode", "tracking_code", "trackingCode"]) ??
    pickString(root, ["short_code", "shortCode", "tracking_code", "trackingCode"])

  return {
    consignmentId: trackingId,
    trackingCode: shortCode ?? trackingId,
    invoice:
      pickString(nested, ["merchant_invoice_id", "merchantInvoiceId", "invoice", "invoice_id"]) ??
      pickString(root, ["merchant_invoice_id", "merchantInvoiceId", "invoice", "invoice_id"]) ??
      fallbackInvoice,
    status: mapped ?? fallbackStatus,
    providerStatus,
  }
}

function statusResultFromBody(
  body: unknown,
  lookup: CourierStatusLookup
): CourierStatusResult {
  const root = asRecord(body)
  const nested =
    asRecord(root?.data) ?? asRecord(root?.parcel) ?? root

  const providerStatus =
    pickProviderStatus(nested) ?? pickProviderStatus(root)

  return {
    consignmentId:
      pickString(nested, ["tracking_id", "trackingId", "consignment_id", "consignmentId"]) ??
      pickString(root, ["tracking_id", "trackingId", "consignment_id", "consignmentId"]) ??
      lookup.consignmentId ??
      lookup.trackingCode ??
      null,
    trackingCode:
      pickString(nested, ["tracking_id", "trackingId", "short_code", "shortCode", "tracking_code", "trackingCode"]) ??
      pickString(root, ["tracking_id", "trackingId", "short_code", "shortCode", "tracking_code", "trackingCode"]) ??
      lookup.trackingCode ??
      lookup.consignmentId ??
      null,
    invoice:
      pickString(nested, ["merchant_invoice_id", "merchantInvoiceId", "invoice", "invoice_id"]) ??
      pickString(root, ["merchant_invoice_id", "merchantInvoiceId", "invoice", "invoice_id"]),
    status: mapProviderStatus(providerStatus),
    providerStatus,
  }
}

function balanceFromBody(body: unknown): number {
  const root = asRecord(body)
  const nested = asRecord(root?.data) ?? root
  const raw =
    nested?.balance ??
    nested?.available_balance ??
    nested?.current_balance ??
    nested?.merchant_balance

  const balance =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : NaN

  if (!Number.isFinite(balance)) {
    throw new CourierProviderError("RedX did not return a balance.", {
      retryable: false,
    })
  }

  return balance
}

async function createRedxOrder(
  credentials: CourierCredentials,
  input: CourierCreateOrderInput
): Promise<CourierConsignment> {
  const payload = buildRedxOrderPayload(input)
  const body = await redxRequest(credentials, "/parcel/v1.0/parcels", {
    method: "POST",
    body: payload,
  })

  return consignmentFromBody(body, input.invoice, "BOOKED")
}

export const redxProvider: CourierProvider = {
  key: REDX_KEY,
  label: "RedX Courier",
  implemented: true,
  liveVerified: false,

  async createOrder(credentials, input) {
    return createRedxOrder(credentials, input)
  },

  async createBulkOrders(credentials, inputs) {
    if (inputs.length === 0) return []

    // Sequential single-parcel calls: RedX's bulk endpoint is not reliably
    // documented across versions, and per-item isolation means one invalid
    // parcel does not abort the rest of the batch.
    const results: CourierBulkItemResult[] = []

    for (const input of inputs) {
      try {
        const consignment = await createRedxOrder(credentials, input)
        results.push({
          ok: true,
          invoice: consignment.invoice ?? input.invoice,
          consignment,
        })
      } catch (error) {
        results.push({
          ok: false,
          invoice: input.invoice,
          error:
            error instanceof Error ? error.message : "RedX booking failed.",
        })
      }
    }

    return results
  },

  async getStatus(credentials, lookup) {
    const consignmentId = lookup.consignmentId?.trim()
    const trackingCode = lookup.trackingCode?.trim()

    if (!consignmentId && !trackingCode) {
      throw new Error("A consignment id or tracking code is required.")
    }

    const identifier = trackingCode ?? consignmentId!
    const body = await redxRequest(
      credentials,
      `/parcel/v1.0/parcels/${encodeURIComponent(identifier)}`,
      { method: "GET" }
    )

    return statusResultFromBody(body, lookup)
  },

  async getBalance(credentials): Promise<CourierBalance> {
    const body = await redxRequest(credentials, "/merchant/v1.0/balance", {
      method: "GET",
    })

    return { currentBalance: balanceFromBody(body) }
  },
}
