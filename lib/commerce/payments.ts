import {
  queryOne,
  rpcOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import type { PaymentResult } from "@/lib/payments/types"

import type { OrderRow, OrderStatus } from "./types"

export type CheckoutOrderRecord = {
  id: string
  public_id: string
  total_minor: number
  currency: string
}

export type PaymentAttemptRecord = {
  id: string
  order_id: string
  workspace_id: string
  store_id: string
  provider_key: string
  provider_reference: string | null
  status: string
  amount_minor: number
  currency: string
  return_url: string | null
}

export type ApplyOrderPaymentOutcome = {
  order_id: string | null
  order_status: OrderStatus | null
  applied: boolean
  rejection_reason: string | null
}

export async function consumeCheckoutAttemptFromDb(
  client: QueryClient,
  key: string,
  limit: number,
  windowSeconds: number
): Promise<boolean> {
  const allowed = await rpcScalar<boolean>(client, "consume_auth_attempt", [
    key,
    limit,
    windowSeconds,
  ])

  return allowed === true
}

export async function createCheckoutOrderFromDb(
  client: QueryClient,
  input: {
    storeId: string
    quantity: number
    customerData: {
      name: string
      email: string
      phone: string
      notes: string
      consent: Record<string, boolean>
    }
    variantId?: string | null
    couponCode?: string | null
    idempotencyKey: string
  }
): Promise<CheckoutOrderRecord> {
  const row = await rpcOne<Pick<OrderRow, "id" | "public_id" | "total_minor" | "currency">>(
    client,
    "create_order",
    [
      input.storeId,
      input.quantity,
      input.customerData,
      input.variantId ?? null,
      input.idempotencyKey,
      input.couponCode ?? null,
    ]
  )

  if (!row) {
    throw new Error("create_order returned no row")
  }

  return {
    id: row.id,
    public_id: row.public_id,
    total_minor: row.total_minor,
    currency: row.currency,
  }
}

export type CodOrderRecord = CheckoutOrderRecord & {
  status: OrderStatus
  payment_method: string
  delivery_zone: string | null
  delivery_charge_minor: number
  advance_minor: number
  advance_status: string
  amount_due_minor: number
}

/**
 * Creates a cash-on-delivery order.
 *
 * Only the shopper's choices are sent: quantity, product option, delivery zone,
 * address and any advance reference. Price, delivery charge, advance amount and
 * the final due are derived from the product and store settings inside
 * `create_cod_order`, the same way `create_order` prices online orders.
 */
export async function createCodOrderFromDb(
  client: QueryClient,
  input: {
    storeId: string
    quantity: number
    customerData: {
      name: string
      email: string
      phone: string
      notes: string
      consent: Record<string, boolean>
    }
    variantId?: string | null
    idempotencyKey: string
    deliveryZone: string
    deliveryAddress: string
    advanceTrxId?: string | null
    advanceSender?: string | null
  }
): Promise<CodOrderRecord> {
  const row = await rpcOne<
    Pick<
      OrderRow,
      | "id"
      | "public_id"
      | "total_minor"
      | "currency"
      | "status"
      | "payment_method"
      | "delivery_zone"
      | "delivery_charge_minor"
      | "advance_minor"
      | "advance_status"
      | "amount_due_minor"
    >
  >(client, "create_cod_order", [
    input.storeId,
    input.quantity,
    input.customerData,
    input.variantId ?? null,
    input.idempotencyKey,
    input.deliveryZone,
    input.deliveryAddress,
    input.advanceTrxId ?? null,
    input.advanceSender ?? null,
  ])

  if (!row) {
    throw new Error("create_cod_order returned no row")
  }

  return {
    id: row.id,
    public_id: row.public_id,
    total_minor: row.total_minor,
    currency: row.currency,
    status: row.status,
    payment_method: row.payment_method ?? "cod",
    delivery_zone: row.delivery_zone ?? null,
    delivery_charge_minor: row.delivery_charge_minor ?? 0,
    advance_minor: row.advance_minor ?? 0,
    advance_status: row.advance_status ?? "NONE",
    amount_due_minor: row.amount_due_minor ?? row.total_minor,
  }
}

export async function createPaymentAttemptFromDb(
  client: QueryClient,
  input: {
    orderId: string
    providerKey: string
    idempotencyKey: string
    returnUrl: string
    cancelUrl: string
  }
): Promise<{
  id: string
  status: string
  amount_minor: number
  currency: string
}> {
  const row = await rpcOne<{
    id: string
    status: string
    amount_minor: number
    currency: string
  }>(client, "create_payment_attempt", [
    input.orderId,
    input.providerKey,
    input.idempotencyKey,
    input.returnUrl,
    input.cancelUrl,
  ])

  if (!row) {
    throw new Error("create_payment_attempt returned no row")
  }

  return {
    id: row.id,
    status: row.status,
    amount_minor: row.amount_minor,
    currency: row.currency,
  }
}

export async function markPaymentAttemptPendingFromDb(
  client: QueryClient,
  attemptId: string,
  providerReference: string,
  metadata: Record<string, unknown>
): Promise<void> {
  const row = await rpcOne<{ id: string }>(
    client,
    "mark_payment_attempt_pending",
    [attemptId, providerReference, metadata]
  )

  if (!row) {
    throw new Error("mark_payment_attempt_pending returned no row")
  }
}

export async function findPaymentAttemptByReferenceFromDb(
  client: QueryClient,
  providerKey: string,
  providerReference: string
): Promise<PaymentAttemptRecord | null> {
  return queryOne<PaymentAttemptRecord>(
    client,
    `select id, order_id, workspace_id, store_id, provider_key,
            provider_reference, status, amount_minor, currency, return_url
     from public.payment_attempts
     where provider_key = $1 and provider_reference = $2`,
    [providerKey, providerReference]
  )
}

export async function applyOrderPaymentResultFromDb(
  client: QueryClient,
  input: {
    providerKey: string
    result: PaymentResult
    reportedAmountMinor: number | null
    reportedCurrency: string | null
  }
): Promise<ApplyOrderPaymentOutcome> {
  const row = await rpcOne<ApplyOrderPaymentOutcome>(
    client,
    "apply_payment_result",
    [
      input.providerKey,
      input.result.providerEventId,
      input.result.providerReference,
      input.result.outcome,
      input.reportedAmountMinor,
      input.reportedCurrency,
      input.result.eventType,
      input.result.payload ?? {},
      input.result.providerTransactionId,
    ]
  )

  if (!row) {
    throw new Error("apply_payment_result returned no row")
  }

  return row
}

export type OrderPaymentProcessing =
  | { kind: "unknown_reference" }
  | {
      kind: "processed"
      attempt: PaymentAttemptRecord
      outcome: ApplyOrderPaymentOutcome
    }

/**
 * The storefront payment path shared by provider webhooks and the test gateway.
 *
 * `reportedFromAttempt` preserves the two callers' different reporting rules:
 * the test gateway reports no independent amount, so the attempt's figures are
 * passed; a real webhook passes what the provider reported (including null), so
 * `apply_payment_result` can reject an amount it could not verify.
 */
export async function processOrderPaymentResult(
  client: QueryClient,
  input: {
    providerKey: string
    result: PaymentResult
    reportedFromAttempt: boolean
  }
): Promise<OrderPaymentProcessing> {
  let attempt: PaymentAttemptRecord | null

  try {
    attempt = await findPaymentAttemptByReferenceFromDb(
      client,
      input.providerKey,
      input.result.providerReference
    )
  } catch {
    return { kind: "unknown_reference" }
  }

  if (!attempt) {
    return { kind: "unknown_reference" }
  }

  const outcome = await applyOrderPaymentResultFromDb(client, {
    providerKey: input.providerKey,
    result: input.result,
    reportedAmountMinor: input.reportedFromAttempt
      ? attempt.amount_minor
      : input.result.amountMinor,
    reportedCurrency: input.reportedFromAttempt
      ? attempt.currency
      : input.result.currency,
  })

  return { kind: "processed", attempt, outcome }
}

export type OrderTestPaymentView = {
  status: string
  amount_minor: number
  currency: string
  order_public_id: string | null
  order_status: OrderStatus | null
  store_name: string | null
}

export async function getOrderTestPaymentViewFromDb(
  client: QueryClient,
  providerKey: string,
  providerReference: string
): Promise<OrderTestPaymentView | null> {
  try {
    return await queryOne<OrderTestPaymentView>(
      client,
      `select a.status, a.amount_minor, a.currency,
              o.public_id as order_public_id,
              o.status as order_status,
              s.name as store_name
       from public.payment_attempts a
       left join public.orders o on o.id = a.order_id
       left join public.stores s on s.id = o.store_id
       where a.provider_key = $1 and a.provider_reference = $2`,
      [providerKey, providerReference]
    )
  } catch {
    return null
  }
}
