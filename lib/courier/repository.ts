import { DatabaseGuardError } from "@/lib/db/errors"
import { query, queryOne, type QueryClient } from "@/lib/db/query"
import {
  toIsoString,
  toIsoStringOrNull,
  toNumberOrNull,
} from "@/lib/db/values"

import type {
  CourierPickup,
  CourierProviderKey,
  CourierStatus,
} from "./types"

export const DEFAULT_COURIER_PROVIDER: CourierProviderKey = "STEADFAST"

function truncateError(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed.slice(0, 500)
}

export type CourierIntegrationView = {
  id: string
  workspaceId: string
  storeId: string
  provider: CourierProviderKey
  enabled: boolean
  hasCredentials: boolean
  pickupStoreId: string | null
  pickupAddress: string | null
  pickupPhone: string | null
  lastVerifiedAt: string | null
  lastVerificationStatus: string | null
  lastVerificationError: string | null
}

export type CourierIntegrationSecret = {
  id: string
  workspaceId: string
  storeId: string
  provider: CourierProviderKey
  enabled: boolean
  apiKeyCiphertext: string | null
  secretKeyCiphertext: string | null
  usernameCiphertext: string | null
  passwordCiphertext: string | null
  pickup: CourierPickup
  lastVerificationStatus: string | null
  lastVerificationError: string | null
}

type IntegrationRow = {
  id: string
  workspace_id: string
  store_id: string
  provider: string
  enabled: boolean
  has_credentials?: boolean
  api_key_ciphertext?: string | null
  secret_key_ciphertext?: string | null
  username_ciphertext?: string | null
  password_ciphertext?: string | null
  pickup_store_id: string | null
  pickup_address: string | null
  pickup_phone: string | null
  last_verified_at: unknown
  last_verification_status: string | null
  last_verification_error: string | null
}

const INTEGRATION_VIEW_COLUMNS = `id, workspace_id, store_id, provider, enabled,
  case provider
    when 'PATHAO' then api_key_ciphertext is not null
      and secret_key_ciphertext is not null
      and username_ciphertext is not null
      and password_ciphertext is not null
    when 'REDX' then api_key_ciphertext is not null
    else api_key_ciphertext is not null
      and secret_key_ciphertext is not null
  end as has_credentials,
  pickup_store_id, pickup_address, pickup_phone,
  last_verified_at, last_verification_status, last_verification_error`

function mapIntegrationView(row: IntegrationRow): CourierIntegrationView {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    storeId: row.store_id,
    provider: row.provider as CourierProviderKey,
    enabled: row.enabled,
    hasCredentials:
      row.has_credentials ??
      Boolean(row.api_key_ciphertext && row.secret_key_ciphertext),
    pickupStoreId: row.pickup_store_id,
    pickupAddress: row.pickup_address,
    pickupPhone: row.pickup_phone,
    lastVerifiedAt: toIsoStringOrNull(row.last_verified_at),
    lastVerificationStatus: row.last_verification_status,
    lastVerificationError: row.last_verification_error,
  }
}

export type CourierShipmentView = {
  id: string
  workspaceId: string
  storeId: string
  orderId: string
  provider: CourierProviderKey
  status: CourierStatus
  consignmentId: string | null
  trackingCode: string | null
  providerStatus: string | null
  invoice: string
  codAmountMinor: number
  attempts: number
  lastError: string | null
  requestedAt: string
  bookedAt: string | null
  lastStatusSyncedAt: string | null
  createdAt: string
  updatedAt: string
}

type ShipmentRow = {
  id: string
  workspace_id: string
  store_id: string
  order_id: string
  provider: string
  status: string
  consignment_id: string | null
  tracking_code: string | null
  provider_status: string | null
  invoice: string
  cod_amount_minor: number
  attempts: number
  last_error: string | null
  requested_at: unknown
  booked_at: unknown
  last_status_synced_at: unknown
  created_at: unknown
  updated_at: unknown
}

function mapShipmentRow(row: ShipmentRow): CourierShipmentView {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    storeId: row.store_id,
    orderId: row.order_id,
    provider: row.provider as CourierProviderKey,
    status: row.status as CourierStatus,
    consignmentId: row.consignment_id,
    trackingCode: row.tracking_code,
    providerStatus: row.provider_status,
    invoice: row.invoice,
    codAmountMinor: toNumberOrNull(row.cod_amount_minor) ?? 0,
    attempts: toNumberOrNull(row.attempts) ?? 0,
    lastError: row.last_error,
    requestedAt: toIsoString(row.requested_at),
    bookedAt: toIsoStringOrNull(row.booked_at),
    lastStatusSyncedAt: toIsoStringOrNull(row.last_status_synced_at),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  }
}

export type CourierBookableOrder = {
  id: string
  workspaceId: string
  storeId: string
  publicId: string
  status: string
  currency: string
  totalMinor: number
  paidAt: string | null
  customerName: string | null
  customerPhone: string | null
  customerNotes: string | null
}

export async function getCourierIntegrationFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string,
  provider: string = DEFAULT_COURIER_PROVIDER
): Promise<CourierIntegrationView | null> {
  const row = await queryOne<IntegrationRow>(
    client,
    `select ${INTEGRATION_VIEW_COLUMNS}
     from public.store_courier_integrations
     where workspace_id = $1 and store_id = $2 and provider = $3
     limit 1`,
    [workspaceId, storeId, provider]
  )

  return row ? mapIntegrationView(row) : null
}

export async function listStoreCourierIntegrationsFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string
): Promise<CourierIntegrationView[]> {
  const rows = await query<IntegrationRow>(
    client,
    `select ${INTEGRATION_VIEW_COLUMNS}
     from public.store_courier_integrations
     where workspace_id = $1 and store_id = $2
     order by case provider
       when 'STEADFAST' then 0
       when 'PATHAO' then 1
       when 'REDX' then 2
       else 3
     end`,
    [workspaceId, storeId]
  )

  return rows.map(mapIntegrationView)
}

export async function saveCourierIntegrationFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    provider?: CourierProviderKey
    enabled: boolean
    replaceCredentials: boolean
    apiKeyCiphertext?: string | null
    secretKeyCiphertext?: string | null
    usernameCiphertext?: string | null
    passwordCiphertext?: string | null
    pickup: CourierPickup
    actorId?: string | null
  }
): Promise<CourierIntegrationView> {
  const provider = input.provider ?? DEFAULT_COURIER_PROVIDER

  const store = await queryOne<{ id: string }>(
    client,
    `select id from public.stores where workspace_id = $1 and id = $2 limit 1`,
    [input.workspaceId, input.storeId]
  )

  if (!store) {
    throw new DatabaseGuardError("22023", "Unknown store.")
  }

  if (input.replaceCredentials) {
    if (provider === "STEADFAST") {
      if (!input.apiKeyCiphertext || !input.secretKeyCiphertext) {
        throw new DatabaseGuardError(
          "22023",
          "Both Steadfast API credentials are required."
        )
      }
    } else if (provider === "PATHAO") {
      if (
        !input.apiKeyCiphertext ||
        !input.secretKeyCiphertext ||
        !input.usernameCiphertext ||
        !input.passwordCiphertext
      ) {
        throw new DatabaseGuardError(
          "22023",
          "Pathao client id, client secret, username and password are required."
        )
      }
    } else if (!input.apiKeyCiphertext) {
      throw new DatabaseGuardError(
        "22023",
        "A RedX API access token is required."
      )
    }
  }

  await query(
    client,
    `insert into public.store_courier_integrations (
       workspace_id, store_id, provider, enabled,
       api_key_ciphertext, secret_key_ciphertext,
       username_ciphertext, password_ciphertext,
       pickup_store_id, pickup_address, pickup_phone
     )
     values (
       $1, $2, $3, $4,
       case when $10::boolean then $5 else null end,
       case when $10::boolean then $6 else null end,
       case when $10::boolean then $11 else null end,
       case when $10::boolean then $12 else null end,
       $7, $8, $9
     )
     on conflict (store_id, provider) do update set
       enabled = excluded.enabled,
       api_key_ciphertext = case
         when $10::boolean then excluded.api_key_ciphertext
         else public.store_courier_integrations.api_key_ciphertext
       end,
       secret_key_ciphertext = case
         when $10::boolean then excluded.secret_key_ciphertext
         else public.store_courier_integrations.secret_key_ciphertext
       end,
       username_ciphertext = case
         when $10::boolean then excluded.username_ciphertext
         else public.store_courier_integrations.username_ciphertext
       end,
       password_ciphertext = case
         when $10::boolean then excluded.password_ciphertext
         else public.store_courier_integrations.password_ciphertext
       end,
       pickup_store_id = excluded.pickup_store_id,
       pickup_address = excluded.pickup_address,
       pickup_phone = excluded.pickup_phone,
       last_verified_at = case
         when $10::boolean then null
         else public.store_courier_integrations.last_verified_at
       end,
       last_verification_status = case
         when $10::boolean then null
         else public.store_courier_integrations.last_verification_status
       end,
       last_verification_error = case
         when $10::boolean then null
         else public.store_courier_integrations.last_verification_error
       end`,
    [
      input.workspaceId,
      input.storeId,
      provider,
      input.enabled,
      input.apiKeyCiphertext ?? null,
      input.secretKeyCiphertext ?? null,
      input.pickup.pickupStoreId,
      input.pickup.pickupAddress,
      input.pickup.pickupPhone,
      input.replaceCredentials,
      input.usernameCiphertext ?? null,
      input.passwordCiphertext ?? null,
    ]
  )

  const saved = await getCourierIntegrationFromDb(
    client,
    input.workspaceId,
    input.storeId,
    provider
  )

  if (!saved) {
    throw new Error("Could not read back the saved courier integration.")
  }

  await insertCourierAuditFromDb(client, {
    workspaceId: input.workspaceId,
    actorId: input.actorId ?? null,
    action: "courier.integration_saved",
    storeId: input.storeId,
    details: {
      provider,
      enabled: input.enabled,
      credentialsReplaced: input.replaceCredentials,
      pickupConfigured: Boolean(
        input.pickup.pickupStoreId ||
          input.pickup.pickupAddress ||
          input.pickup.pickupPhone
      ),
    },
  })

  return saved
}

export async function removeCourierIntegrationFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string,
  provider: string = DEFAULT_COURIER_PROVIDER,
  actorId?: string | null
): Promise<boolean> {
  const rows = await query<{ id: string }>(
    client,
    `delete from public.store_courier_integrations
     where workspace_id = $1 and store_id = $2 and provider = $3
     returning id`,
    [workspaceId, storeId, provider]
  )

  const removed = rows.length > 0

  await insertCourierAuditFromDb(client, {
    workspaceId,
    actorId: actorId ?? null,
    action: "courier.integration_removed",
    storeId,
    details: { provider, removed },
  })

  return removed
}

export async function getCourierIntegrationSecretFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string,
  provider: string = DEFAULT_COURIER_PROVIDER
): Promise<CourierIntegrationSecret | null> {
  const row = await queryOne<IntegrationRow>(
    client,
    `select id, workspace_id, store_id, provider, enabled,
            api_key_ciphertext, secret_key_ciphertext,
            username_ciphertext, password_ciphertext,
            pickup_store_id, pickup_address, pickup_phone,
            last_verified_at, last_verification_status, last_verification_error
     from public.store_courier_integrations
     where workspace_id = $1 and store_id = $2 and provider = $3
     limit 1`,
    [workspaceId, storeId, provider]
  )

  if (!row) return null

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    storeId: row.store_id,
    provider: row.provider as CourierProviderKey,
    enabled: row.enabled,
    apiKeyCiphertext: row.api_key_ciphertext ?? null,
    secretKeyCiphertext: row.secret_key_ciphertext ?? null,
    usernameCiphertext: row.username_ciphertext ?? null,
    passwordCiphertext: row.password_ciphertext ?? null,
    pickup: {
      pickupStoreId: row.pickup_store_id,
      pickupAddress: row.pickup_address,
      pickupPhone: row.pickup_phone,
    },
    lastVerificationStatus: row.last_verification_status,
    lastVerificationError: row.last_verification_error,
  }
}

export async function markCourierIntegrationVerifiedFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    provider?: CourierProviderKey
    ok: boolean
    error?: string | null
  }
): Promise<void> {
  const provider = input.provider ?? DEFAULT_COURIER_PROVIDER

  await query(
    client,
    `update public.store_courier_integrations
     set last_verified_at = now(),
         last_verification_status = $4,
         last_verification_error = $5
     where workspace_id = $1 and store_id = $2 and provider = $3`,
    [
      input.workspaceId,
      input.storeId,
      provider,
      input.ok ? "OK" : "FAILED",
      input.ok ? null : truncateError(input.error) ?? "Verification failed",
    ]
  )
}

export async function loadOrderForCourierFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string
): Promise<CourierBookableOrder | null> {
  const row = await queryOne<{
    id: string
    workspace_id: string
    store_id: string
    public_id: string
    status: string
    currency: string
    total_minor: number
    paid_at: unknown
    customer_name: string | null
    customer_phone: string | null
    customer_notes: string | null
  }>(
    client,
    `select o.id, o.workspace_id, o.store_id, o.public_id,
            o.status::text as status, o.currency, o.total_minor, o.paid_at,
            o.customer_name, o.customer_phone, o.customer_notes
     from public.orders o
     where o.workspace_id = $1
       and o.id = $2
       and not public.is_order_withheld(o.id)
     limit 1`,
    [workspaceId, orderId]
  )

  if (!row) return null

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    storeId: row.store_id,
    publicId: row.public_id,
    status: row.status,
    currency: row.currency,
    totalMinor: toNumberOrNull(row.total_minor) ?? 0,
    paidAt: toIsoStringOrNull(row.paid_at),
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    customerNotes: row.customer_notes,
  }
}

export async function loadOrderItemDescriptionFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string
): Promise<string | null> {
  const rows = await query<{ title: string; quantity: number }>(
    client,
    `select title, quantity
     from public.order_items
     where workspace_id = $1 and order_id = $2
     order by created_at asc, id asc`,
    [workspaceId, orderId]
  )

  if (rows.length === 0) return null

  const text = rows
    .map((row) => `${toNumberOrNull(row.quantity) ?? 1} x ${row.title}`)
    .join(", ")
    .slice(0, 500)

  return text.length > 0 ? text : null
}

export type BeginBookingResult =
  | { ok: true; shipment: CourierShipmentView }
  | {
      ok: false
      reason: "already_booked" | "booking_in_progress"
      shipment: CourierShipmentView
    }

export async function beginCourierBookingFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    orderId: string
    provider: CourierProviderKey
    invoice: string
    codAmountMinor: number
  }
): Promise<BeginBookingResult> {
  const rows = await query<ShipmentRow>(
    client,
    `insert into public.courier_consignments (
       workspace_id, store_id, order_id, provider, status,
       invoice, cod_amount_minor, attempts, last_error
     )
     values ($1, $2, $3, $4, 'PENDING'::public.courier_status, $5, $6, 1, null)
     on conflict (order_id) do update set
       provider = excluded.provider,
       status = 'PENDING'::public.courier_status,
       consignment_id = null,
       tracking_code = null,
       provider_status = null,
       invoice = excluded.invoice,
       cod_amount_minor = excluded.cod_amount_minor,
       attempts = public.courier_consignments.attempts + 1,
       last_error = null,
       requested_at = now(),
       booked_at = null,
       last_status_synced_at = null
     where public.courier_consignments.status = 'FAILED'::public.courier_status
        or (
          public.courier_consignments.status = 'PENDING'::public.courier_status
          and public.courier_consignments.updated_at < now() - interval '5 minutes'
        )
     returning *`,
    [
      input.workspaceId,
      input.storeId,
      input.orderId,
      input.provider,
      input.invoice,
      input.codAmountMinor,
    ]
  )

  if (rows[0]) {
    return { ok: true, shipment: mapShipmentRow(rows[0]) }
  }

  const existing = await getCourierShipmentForOrderFromDb(
    client,
    input.workspaceId,
    input.orderId
  )

  if (!existing) {
    throw new DatabaseGuardError(
      "P0019",
      "This order could not be queued for courier booking."
    )
  }

  return {
    ok: false,
    reason: existing.status === "PENDING" ? "booking_in_progress" : "already_booked",
    shipment: existing,
  }
}

export async function completeCourierBookingFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    shipmentId: string
    consignmentId: string
    trackingCode: string | null
    providerStatus: string | null
    status: CourierStatus
  }
): Promise<CourierShipmentView | null> {
  const row = await queryOne<ShipmentRow>(
    client,
    `update public.courier_consignments
     set status = $3::public.courier_status,
         consignment_id = $4,
         tracking_code = $5,
         provider_status = $6,
         last_error = null,
         booked_at = now(),
         last_status_synced_at = now()
     where id = $1
       and workspace_id = $2
       and status = 'PENDING'::public.courier_status
     returning *`,
    [
      input.shipmentId,
      input.workspaceId,
      input.status,
      input.consignmentId,
      input.trackingCode,
      input.providerStatus,
    ]
  )

  return row ? mapShipmentRow(row) : null
}

export async function failCourierBookingFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    shipmentId: string
    error: string
  }
): Promise<CourierShipmentView | null> {
  const row = await queryOne<ShipmentRow>(
    client,
    `update public.courier_consignments
     set status = 'FAILED'::public.courier_status,
         last_error = $3
     where id = $1
       and workspace_id = $2
       and status = 'PENDING'::public.courier_status
     returning *`,
    [
      input.shipmentId,
      input.workspaceId,
      truncateError(input.error) ?? "Courier booking failed",
    ]
  )

  return row ? mapShipmentRow(row) : null
}

export async function updateCourierShipmentStatusFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    shipmentId: string
    status: CourierStatus | null
    providerStatus: string | null
  }
): Promise<CourierShipmentView | null> {
  const row = await queryOne<ShipmentRow>(
    client,
    `update public.courier_consignments
     set status = coalesce($3::text::public.courier_status, status),
         provider_status = coalesce($4, provider_status),
         last_status_synced_at = now(),
         last_error = null
     where id = $1 and workspace_id = $2
     returning *`,
    [
      input.shipmentId,
      input.workspaceId,
      input.status,
      input.providerStatus,
    ]
  )

  return row ? mapShipmentRow(row) : null
}

export async function getCourierShipmentForOrderFromDb(
  client: QueryClient,
  workspaceId: string,
  orderId: string
): Promise<CourierShipmentView | null> {
  const row = await queryOne<ShipmentRow>(
    client,
    `select * from public.courier_consignments
     where workspace_id = $1 and order_id = $2
     limit 1`,
    [workspaceId, orderId]
  )

  return row ? mapShipmentRow(row) : null
}

export async function listCourierShipmentsForOrdersFromDb(
  client: QueryClient,
  workspaceId: string,
  orderIds: string[]
): Promise<CourierShipmentView[]> {
  if (orderIds.length === 0) return []

  const rows = await query<ShipmentRow>(
    client,
    `select * from public.courier_consignments
     where workspace_id = $1 and order_id = any($2::uuid[])`,
    [workspaceId, orderIds]
  )

  return rows.map(mapShipmentRow)
}

export async function findCourierShipmentByProviderRefFromDb(
  client: QueryClient,
  provider: string,
  refs: {
    consignmentId?: string | null
    trackingCode?: string | null
    invoice?: string | null
  }
): Promise<CourierShipmentView | null> {
  const consignmentId = refs.consignmentId?.trim() || null
  const trackingCode = refs.trackingCode?.trim() || null
  const invoice = refs.invoice?.trim() || null

  if (!consignmentId && !trackingCode && !invoice) return null

  const row = await queryOne<ShipmentRow>(
    client,
    `select * from public.courier_consignments
     where provider = $1
       and (
         ($2::text is not null and consignment_id = $2)
         or ($3::text is not null and tracking_code = $3)
         or ($4::text is not null and invoice = $4)
       )
     order by case
       when $2::text is not null and consignment_id = $2 then 0
       when $3::text is not null and tracking_code = $3 then 1
       else 2
     end
     limit 1`,
    [provider, consignmentId, trackingCode, invoice]
  )

  return row ? mapShipmentRow(row) : null
}

export async function recordCourierWebhookEventFromDb(
  client: QueryClient,
  input: {
    workspaceId: string | null
    provider: string
    dedupeKey: string
    consignmentId: string | null
    trackingCode: string | null
    providerStatus: string | null
  }
): Promise<{ inserted: boolean; id: string | null }> {
  const row = await queryOne<{ id: string }>(
    client,
    `insert into public.courier_webhook_events (
       workspace_id, provider, dedupe_key, consignment_id, tracking_code, provider_status
     )
     values ($1, $2, $3, $4, $5, $6)
     on conflict (provider, dedupe_key) do nothing
     returning id`,
    [
      input.workspaceId,
      input.provider,
      input.dedupeKey.slice(0, 256),
      input.consignmentId,
      input.trackingCode,
      input.providerStatus,
    ]
  )

  return { inserted: Boolean(row), id: row?.id ?? null }
}

export async function markCourierWebhookProcessedFromDb(
  client: QueryClient,
  eventId: string
): Promise<void> {
  await query(
    client,
    `update public.courier_webhook_events
     set processed_at = now()
     where id = $1`,
    [eventId]
  )
}

export async function insertCourierAuditFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    actorId: string | null
    action: string
    storeId?: string | null
    orderId?: string | null
    consignmentId?: string | null
    details?: Record<string, unknown>
  }
): Promise<void> {
  await query(
    client,
    `insert into public.courier_audit_events (
       workspace_id, actor_id, action, store_id, order_id, consignment_id, details
     )
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      input.workspaceId,
      input.actorId,
      input.action,
      input.storeId ?? null,
      input.orderId ?? null,
      input.consignmentId ?? null,
      JSON.stringify(input.details ?? {}),
    ]
  )
}

