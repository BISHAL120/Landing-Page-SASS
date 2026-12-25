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
 * Pathao Courier client (Aladdin API).
 *
 * LIVE VERIFICATION: UNVERIFIED_LIVE. The request/response shapes below follow
 * Pathao's documented merchant API (password grant at
 * `POST /aladdin/api/v1/issue-token`, order creation at `POST
 * /aladdin/api/v1/orders`, order lookup at `GET /aladdin/api/v1/orders/{id}`,
 * balance at `GET /aladdin/api/v1/merchant/balance`). None of them has been
 * exercised against a live merchant account here; response parsing stays
 * tolerant because portal versions differ. Treat every field as needing
 * confirmation with a real parcel before relying on it.
 *
 * Auth uses Pathao client id/secret + merchant username/password, exchanged for
 * a short-lived bearer token per request. Credentials and tokens are never
 * included in error messages.
 */

export const PATHAO_KEY = "PATHAO" as const
export const PATHAO_LIVE_STATUS = "UNVERIFIED_LIVE" as const
export const PATHAO_DEFAULT_BASE_URL = "https://api-hermes.pathao.com"

const REQUEST_TIMEOUT_MS = 15_000

function pathaoBaseUrl(): string {
  const configured = process.env.PATHAO_API_BASE_URL?.trim()
  return (configured || PATHAO_DEFAULT_BASE_URL).replace(/\/+$/, "")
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
    "order_status",
    "delivery_status",
    "consignment_status",
    "status",
    "deliveryStatus",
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
    const direct = pickString(record, [
      "message",
      "error_description",
      "error",
      "detail",
    ])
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

  const status = numericStatus(record.code) ?? numericStatus(record.status)
  const type = typeof record.type === "string" ? record.type.toLowerCase() : ""
  const failed =
    type === "error" ||
    record.success === false ||
    (status !== null && status >= 400)

  if (!failed) return null

  const resolved = status ?? 400
  return {
    status: resolved,
    message: providerMessageFrom(body, `Pathao returned status ${resolved}`),
  }
}

async function pathaoHttp(
  url: string,
  init: RequestInit
): Promise<unknown> {
  let response: Response

  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    // Never echo credentials, headers or bearer tokens.
    throw new CourierProviderError(
      `Could not reach Pathao: ${error instanceof Error ? error.message : "network error"}`,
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
      `Pathao API error (${response.status}): ${providerMessageFrom(body, response.statusText || "request failed")}`,
      { status: response.status, retryable }
    )
  }

  const envelopeFailure = isFailureEnvelope(body)
  if (envelopeFailure) {
    const retryable =
      envelopeFailure.status >= 500 || envelopeFailure.status === 429
    throw new CourierProviderError(
      `Pathao API error (${envelopeFailure.status}): ${envelopeFailure.message}`,
      { status: envelopeFailure.status, retryable }
    )
  }

  return body
}

function requiredCredentials(credentials: CourierCredentials): {
  clientId: string
  clientSecret: string
  username: string
  password: string
} {
  const clientId = credentials.apiKey?.trim() ?? ""
  const clientSecret = credentials.secretKey?.trim() ?? ""
  const username = credentials.username?.trim() ?? ""
  const password = credentials.password?.trim() ?? ""

  if (!clientId || !clientSecret || !username || !password) {
    throw new CourierProviderError(
      "Pathao credentials are incomplete. Save the client id, client secret, username and password.",
      { retryable: false }
    )
  }

  return { clientId, clientSecret, username, password }
}

async function issuePathaoToken(credentials: CourierCredentials): Promise<string> {
  const { clientId, clientSecret, username, password } =
    requiredCredentials(credentials)

  const body = await pathaoHttp(
    `${pathaoBaseUrl()}/aladdin/api/v1/issue-token`,
    {
      method: "POST",
      headers: new Headers({
        "Content-Type": "application/json",
        Accept: "application/json",
      }),
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        username,
        password,
        grant_type: "password",
      }),
    }
  )

  const root = asRecord(body)
  const nested = asRecord(root?.data)
  const token =
    pickString(nested, ["access_token", "accessToken", "token"]) ??
    pickString(root, ["access_token", "accessToken", "token"])

  if (!token) {
    throw new CourierProviderError(
      "Pathao did not return an access token.",
      { retryable: false }
    )
  }

  return token
}

async function pathaoRequestWithToken(
  token: string,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown }
): Promise<unknown> {
  const headers = new Headers({
    "Content-Type": "application/json",
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
  })

  return pathaoHttp(`${pathaoBaseUrl()}${path}`, {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

async function pathaoRequest(
  credentials: CourierCredentials,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown }
): Promise<unknown> {
  const token = await issuePathaoToken(credentials)
  return pathaoRequestWithToken(token, path, init)
}

export function buildPathaoOrderPayload(
  input: CourierCreateOrderInput
): Record<string, unknown> {
  if (input.currency.trim().toUpperCase() !== "BDT") {
    throw new Error("Pathao only collects Bangladesh Taka (BDT).")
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
    throw new Error("A Pathao pickup store id is required.")
  }
  if (!/^\d+$/.test(pickupStoreId)) {
    throw new Error("The Pathao pickup store id must be numeric.")
  }

  const payload: Record<string, unknown> = {
    store_id: Number(pickupStoreId),
    merchant_order_id: input.invoice.trim(),
    recipient_name: recipientName,
    recipient_phone: recipientPhone,
    recipient_address: recipientAddress,
    // Normal 48-hour delivery / parcel item type; documented defaults, unverified live.
    delivery_type: 48,
    item_type: 2,
    item_quantity: 1,
    item_weight: 0.5,
    // Pathao's amount_to_collect is in Taka, not minor units.
    amount_to_collect: input.codAmountMinor / 100,
    item_description: input.itemDescription?.trim() || "Parcel",
  }

  const note = input.note?.trim()
  if (note) payload.special_instruction = note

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
    asRecord(root?.data) ??
    asRecord(root?.order) ??
    asRecord(root?.consignment) ??
    root

  const consignmentId =
    pickString(nested, [
      "consignment_id",
      "consignmentId",
      "order_id",
      "orderId",
      "id",
    ]) ??
    pickString(root, ["consignment_id", "consignmentId", "order_id", "orderId", "id"])

  if (!consignmentId) {
    throw new CourierProviderError("Pathao did not return a consignment id.", {
      retryable: false,
    })
  }

  const providerStatus =
    pickProviderStatus(nested) ?? pickProviderStatus(root)
  const mapped = mapProviderStatus(providerStatus)

  return {
    consignmentId,
    trackingCode:
      pickString(nested, [
        "short_code",
        "shortCode",
        "tracking_code",
        "trackingCode",
        "consignment_code",
      ]) ??
      pickString(root, [
        "short_code",
        "shortCode",
        "tracking_code",
        "trackingCode",
        "consignment_code",
      ]),
    invoice:
      pickString(nested, ["merchant_order_id", "merchantOrderId", "invoice", "invoice_id"]) ??
      pickString(root, ["merchant_order_id", "merchantOrderId", "invoice", "invoice_id"]) ??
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
    asRecord(root?.data) ?? asRecord(root?.order) ?? root

  const providerStatus =
    pickProviderStatus(nested) ?? pickProviderStatus(root)

  return {
    consignmentId:
      pickString(nested, ["consignment_id", "consignmentId", "order_id", "orderId"]) ??
      pickString(root, ["consignment_id", "consignmentId", "order_id", "orderId"]) ??
      lookup.consignmentId ??
      null,
    trackingCode:
      pickString(nested, ["short_code", "shortCode", "tracking_code", "trackingCode"]) ??
      pickString(root, ["short_code", "shortCode", "tracking_code", "trackingCode"]) ??
      lookup.trackingCode ??
      null,
    invoice:
      pickString(nested, ["merchant_order_id", "merchantOrderId", "invoice", "invoice_id"]) ??
      pickString(root, ["merchant_order_id", "merchantOrderId", "invoice", "invoice_id"]),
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
    throw new CourierProviderError("Pathao did not return a balance.", {
      retryable: false,
    })
  }

  return balance
}

export const pathaoProvider: CourierProvider = {
  key: PATHAO_KEY,
  label: "Pathao Courier",
  implemented: true,
  liveVerified: false,

  async createOrder(credentials, input) {
    const payload = buildPathaoOrderPayload(input)
    const body = await pathaoRequest(credentials, "/aladdin/api/v1/orders", {
      method: "POST",
      body: payload,
    })

    return consignmentFromBody(body, input.invoice, "BOOKED")
  },

  async createBulkOrders(credentials, inputs) {
    if (inputs.length === 0) return []

    // Pathao's bulk endpoint is not reliably documented across portal
    // versions, so call the verified-shape single-order endpoint in order and
    // keep per-item failure isolation (one bad parcel does not fail the batch).
    const token = await issuePathaoToken(credentials)
    const results: CourierBulkItemResult[] = []

    for (const input of inputs) {
      try {
        const payload = buildPathaoOrderPayload(input)
        const body = await pathaoRequestWithToken(
          token,
          "/aladdin/api/v1/orders",
          { method: "POST", body: payload }
        )
        const consignment = consignmentFromBody(body, input.invoice, "BOOKED")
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
            error instanceof Error ? error.message : "Pathao booking failed.",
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

    const path = consignmentId
      ? `/aladdin/api/v1/orders/${encodeURIComponent(consignmentId)}`
      : `/aladdin/api/v1/orders/short-code/${encodeURIComponent(trackingCode!)}`

    const body = await pathaoRequest(credentials, path, { method: "GET" })
    return statusResultFromBody(body, lookup)
  },

  async getBalance(credentials): Promise<CourierBalance> {
    const body = await pathaoRequest(
      credentials,
      "/aladdin/api/v1/merchant/balance",
      { method: "GET" }
    )

    return { currentBalance: balanceFromBody(body) }
  },
}
