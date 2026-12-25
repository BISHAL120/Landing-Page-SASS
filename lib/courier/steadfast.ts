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

export { CourierProviderError, mapProviderStatus } from "./status"

/**
 * Steadfast Courier client.
 *
 * LIVE VERIFICATION: UNVERIFIED. The request/response shapes below follow the
 * documented Steadfast v1 API at portal.packzy.com (`Api-Key` +
 * `Secret-Key` headers, `POST /create_order`, `POST /create_order/bulk_order`,
 * `GET /status_by_cid/{id}`, `GET /status_by_trackingcode/{code}`,
 * `GET /get_balance`). They have NOT been exercised against a live merchant
 * account, and response parsing is deliberately tolerant of both flat and
 * `{ consignment: ... }` shapes because the public docs and account responses
 * vary between API versions. Treat every live field as needing confirmation.
 */

export const STEADFAST_KEY = "STEADFAST" as const
export const STEADFAST_LIVE_STATUS = "UNVERIFIED_LIVE" as const
export const STEADFAST_DEFAULT_BASE_URL = "https://portal.packzy.com/api/v1"

const REQUEST_TIMEOUT_MS = 15_000

function steadfastBaseUrl(): string {
  const configured = process.env.STEADFAST_API_BASE_URL?.trim()
  return (configured || STEADFAST_DEFAULT_BASE_URL).replace(/\/+$/, "")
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

/**
 * Picks the provider's human status without mistaking the envelope's numeric
 * HTTP-style `status: 200` for a delivery status.
 */
function pickProviderStatus(
  record: Record<string, unknown> | null
): string | null {
  if (!record) return null

  for (const key of [
    "delivery_status",
    "consignment_status",
    "status",
    "deliveryStatus",
  ]) {
    const value = record[key]

    if (typeof value === "string" && value.trim().length > 0 && !/^\d+$/.test(value.trim())) {
      return value.trim()
    }
  }

  return null
}

function providerMessageFrom(body: unknown, fallback: string): string {
  const record = asRecord(body)

  if (record) {
    const direct = pickString(record, ["message", "error", "detail"])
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

function isFailureEnvelope(body: unknown): { message: string; status: number } | null {
  const record = asRecord(body)
  if (!record) return null

  const status = record.status
  if (typeof status === "number" && status >= 400) {
    return {
      status,
      message: providerMessageFrom(record, `Steadfast returned status ${status}`),
    }
  }

  return null
}

async function steadfastRequest(
  credentials: CourierCredentials,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown } = { method: "GET" }
): Promise<unknown> {
  const url = `${steadfastBaseUrl()}${path}`
  const headers = new Headers({
    "Content-Type": "application/json",
    "Api-Key": credentials.apiKey,
    "Secret-Key": credentials.secretKey,
  })

  let response: Response

  try {
    response = await fetch(url, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    // Never echo the credentials or request headers. A network failure is
    // retryable: the provider may have never received the request.
    throw new CourierProviderError(
      `Could not reach Steadfast: ${error instanceof Error ? error.message : "network error"}`,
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
    const retryable = response.status >= 500 || response.status === 429 || response.status === 408
    throw new CourierProviderError(
      `Steadfast API error (${response.status}): ${providerMessageFrom(body, response.statusText || "request failed")}`,
      { status: response.status, retryable }
    )
  }

  const envelopeFailure = isFailureEnvelope(body)
  if (envelopeFailure) {
    const retryable = envelopeFailure.status >= 500 || envelopeFailure.status === 429
    throw new CourierProviderError(
      `Steadfast API error (${envelopeFailure.status}): ${envelopeFailure.message}`,
      { status: envelopeFailure.status, retryable }
    )
  }

  return body
}

export function buildSteadfastOrderPayload(
  input: CourierCreateOrderInput
): Record<string, unknown> {
  if (input.currency.trim().toUpperCase() !== "BDT") {
    throw new Error("Steadfast only collects Bangladesh Taka (BDT).")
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

  const payload: Record<string, unknown> = {
    invoice: input.invoice.trim(),
    recipient_name: recipientName,
    recipient_phone: recipientPhone,
    recipient_address: recipientAddress,
    // Steadfast's documented field is in Taka, not minor units.
    cod_amount: input.codAmountMinor / 100,
  }

  const note = input.note?.trim()
  if (note) payload.note = note

  const description = input.itemDescription?.trim()
  if (description) payload.item_description = description

  const pickupStoreId = input.pickup?.pickupStoreId?.trim()
  if (pickupStoreId) payload.pickup_store_id = pickupStoreId

  const pickupAddress = input.pickup?.pickupAddress?.trim()
  if (pickupAddress) payload.pickup_address = pickupAddress

  const pickupPhone = input.pickup?.pickupPhone?.trim()
  if (pickupPhone) payload.pickup_phone = pickupPhone

  return payload
}

function consignmentFromBody(
  body: unknown,
  fallbackInvoice: string | null,
  fallbackStatus: CourierStatus | null
): CourierConsignment {
  const root = asRecord(body)
  const nested =
    asRecord(root?.consignment) ??
    asRecord(root?.consignment_data) ??
    asRecord(root?.data) ??
    root

  const consignmentId =
    pickString(nested, ["consignment_id", "consignmentId", "cid"]) ??
    pickString(root, ["consignment_id", "consignmentId", "cid"])

  if (!consignmentId) {
    throw new CourierProviderError("Steadfast did not return a consignment id.", {
      retryable: false,
    })
  }

  const providerStatus =
    pickProviderStatus(nested) ?? pickProviderStatus(root)
  const mapped = mapProviderStatus(providerStatus)

  return {
    consignmentId,
    trackingCode:
      pickString(nested, ["tracking_code", "trackingCode"]) ??
      pickString(root, ["tracking_code", "trackingCode"]),
    invoice:
      pickString(nested, ["invoice", "invoice_id"]) ??
      pickString(root, ["invoice", "invoice_id"]) ??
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
    asRecord(root?.consignment) ??
    asRecord(root?.data) ??
    root

  const providerStatus =
    pickProviderStatus(nested) ?? pickProviderStatus(root)

  return {
    consignmentId:
      pickString(nested, ["consignment_id", "consignmentId", "cid"]) ??
      pickString(root, ["consignment_id", "consignmentId", "cid"]) ??
      lookup.consignmentId ??
      null,
    trackingCode:
      pickString(nested, ["tracking_code", "trackingCode"]) ??
      pickString(root, ["tracking_code", "trackingCode"]) ??
      lookup.trackingCode ??
      null,
    invoice:
      pickString(nested, ["invoice", "invoice_id"]) ??
      pickString(root, ["invoice", "invoice_id"]),
    status: mapProviderStatus(providerStatus),
    providerStatus,
  }
}

function bulkItemsFromBody(body: unknown): unknown[] {
  if (Array.isArray(body)) return body

  const root = asRecord(body)
  if (!root) return []

  for (const key of ["data", "consignments", "results", "orders"]) {
    if (Array.isArray(root[key])) {
      return root[key] as unknown[]
    }
  }

  return []
}

function bulkItemError(item: unknown): string | null {
  const record = asRecord(item)
  if (!record) return "Unrecognised bulk response item"

  const status = record.status
  if (typeof status === "number" && status >= 400) {
    return providerMessageFrom(record, `Steadfast returned status ${status}`)
  }

  const hasConsignmentShape =
    pickString(record, ["consignment_id", "consignmentId", "cid"]) !== null ||
    asRecord(record.consignment) !== null

  if (!hasConsignmentShape) {
    const message = pickString(record, ["error", "message"])
    if (message) return message
  }

  return null
}

export const steadfastProvider: CourierProvider = {
  key: STEADFAST_KEY,
  label: "Steadfast Courier",
  implemented: true,
  liveVerified: false,

  async createOrder(credentials, input) {
    const body = await steadfastRequest(credentials, "/create_order", {
      method: "POST",
      body: buildSteadfastOrderPayload(input),
    })

    return consignmentFromBody(body, input.invoice, "BOOKED")
  },

  async createBulkOrders(credentials, inputs) {
    if (inputs.length === 0) return []

    const body = await steadfastRequest(credentials, "/create_order/bulk_order", {
      method: "POST",
      body: { data: inputs.map((input) => buildSteadfastOrderPayload(input)) },
    })

    const items = bulkItemsFromBody(body)
    const byInvoice = new Map<string, CourierBulkItemResult>()
    const byIndex: Array<CourierBulkItemResult | undefined> = []

    items.forEach((item, index) => {
      const input = inputs[index]
      const record = asRecord(item)
      const nested = asRecord(record?.consignment) ?? record
      const invoice =
        pickString(nested, ["invoice", "invoice_id"]) ??
        pickString(record, ["invoice", "invoice_id"]) ??
        input?.invoice ??
        null

      const error = bulkItemError(item)

      if (error) {
        const failed: CourierBulkItemResult = {
          ok: false,
          invoice,
          error,
        }
        byIndex[index] = failed
        if (invoice) byInvoice.set(invoice, failed)
        return
      }

      try {
        const consignment = consignmentFromBody(item, invoice, "BOOKED")
        const success: CourierBulkItemResult = {
          ok: true,
          invoice: consignment.invoice ?? invoice ?? input?.invoice ?? "",
          consignment,
        }
        byIndex[index] = success
        byInvoice.set(success.invoice, success)
      } catch (caught) {
        const failed: CourierBulkItemResult = {
          ok: false,
          invoice,
          error: caught instanceof Error ? caught.message : "Invalid provider response",
        }
        byIndex[index] = failed
        if (invoice) byInvoice.set(invoice, failed)
      }
    })

    return inputs.map((input, index) => {
      return (
        byInvoice.get(input.invoice) ??
        byIndex[index] ??
        ({
          ok: false,
          invoice: input.invoice,
          error: "Steadfast returned no result for this order.",
        } satisfies CourierBulkItemResult)
      )
    })
  },

  async getStatus(credentials, lookup) {
    const consignmentId = lookup.consignmentId?.trim()
    const trackingCode = lookup.trackingCode?.trim()

    if (!consignmentId && !trackingCode) {
      throw new Error("A consignment id or tracking code is required.")
    }

    const path = consignmentId
      ? `/status_by_cid/${encodeURIComponent(consignmentId)}`
      : `/status_by_trackingcode/${encodeURIComponent(trackingCode!)}`

    const body = await steadfastRequest(credentials, path, { method: "GET" })
    return statusResultFromBody(body, lookup)
  },

  async getBalance(credentials): Promise<CourierBalance> {
    const body = await steadfastRequest(credentials, "/get_balance", {
      method: "GET",
    })
    const root = asRecord(body)
    const nested = asRecord(root?.data) ?? root
    const raw = nested?.current_balance ?? nested?.balance ?? nested?.currentBalance

    const balance =
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && raw.trim() !== ""
          ? Number(raw)
          : NaN

    if (!Number.isFinite(balance)) {
      throw new CourierProviderError("Steadfast did not return a balance.", {
        retryable: false,
      })
    }

    return { currentBalance: balance }
  },
}
