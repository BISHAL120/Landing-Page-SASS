import {
  courierPickupStoreProblem,
  credentialFieldsMessage,
  decryptCourierCredentials,
  missingCiphertextFields,
} from "./credentials"
import {
  beginCourierBookingFromDb,
  completeCourierBookingFromDb,
  DEFAULT_COURIER_PROVIDER,
  failCourierBookingFromDb,
  getCourierIntegrationSecretFromDb,
  getCourierShipmentForOrderFromDb,
  insertCourierAuditFromDb,
  loadOrderForCourierFromDb,
  loadOrderItemDescriptionFromDb,
  updateCourierShipmentStatusFromDb,
  type CourierShipmentView,
} from "./repository"
import { CourierProviderError } from "./status"
import type {
  CourierCreateOrderInput,
  CourierCredentials,
  CourierProvider,
  CourierProviderKey,
  CourierStatusResult,
  CourierTransactionRunner,
} from "./types"

export const MAX_BULK_BOOKINGS = 50

const PAID_STATUSES = new Set(["PAID", "PROCESSING", "COMPLETED"])
const BOOKABLE_STATUSES = new Set([
  "PENDING_PAYMENT",
  "PAID",
  "PROCESSING",
  "COMPLETED",
])

export type BookErrorCode =
  | "NOT_FOUND"
  | "NOT_CONFIGURED"
  | "NOT_BOOKABLE"
  | "ALREADY_BOOKED"
  | "BOOKING_IN_PROGRESS"
  | "ENCRYPTION_UNAVAILABLE"
  | "PROVIDER_ERROR"

export type BookOrderResult =
  | { ok: true; shipment: CourierShipmentView }
  | {
      ok: false
      code: BookErrorCode
      error: string
      retryable?: boolean
      shipment?: CourierShipmentView
    }

type BookOrderFailure = Extract<BookOrderResult, { ok: false }>

export type CourierDeps = {
  run: CourierTransactionRunner
  provider: CourierProvider
}

export type BookOrderCourierInput = {
  workspaceId: string
  orderId: string
  actorId?: string | null
  provider?: CourierProviderKey
  recipientAddress?: string | null
  recipientPhone?: string | null
  note?: string | null
}

function actorContext(input: {
  workspaceId: string
  actorId?: string | null
}) {
  return {
    workspaceId: input.workspaceId,
    userId: input.actorId ?? undefined,
    actor: "service" as const,
  }
}

export function isBookableOrderStatus(status: string): boolean {
  return BOOKABLE_STATUSES.has(status)
}

/**
 * COD is what the shopper still owes. A paid order has nothing to collect; an
 * unpaid order collects its full total in cash.
 */
export function computeOrderDueMinor(order: {
  status: string
  paidAt?: string | null
  totalMinor: number
}): number {
  if (order.paidAt) return 0
  if (PAID_STATUSES.has(order.status)) return 0
  return Math.max(0, order.totalMinor)
}

function clean(value: string | null | undefined): string {
  return value?.trim() ?? ""
}

export async function bookOrderCourier(
  input: BookOrderCourierInput,
  deps: CourierDeps
): Promise<BookOrderResult> {
  const providerKey = input.provider ?? deps.provider.key ?? DEFAULT_COURIER_PROVIDER

  if (deps.provider.key !== providerKey) {
    return {
      ok: false,
      code: "PROVIDER_ERROR",
      error:
        "The selected courier provider does not match the booking client.",
      retryable: false,
    }
  }

  if (!deps.provider.implemented) {
    return {
      ok: false,
      code: "NOT_CONFIGURED",
      error: "This courier provider is not implemented yet.",
      retryable: false,
    }
  }

  const started = await deps.run(
    actorContext(input),
    async (
      client
    ): Promise<
      | {
          ok: true
          storeId: string
          shipmentId: string
          shipment: CourierShipmentView
          credentials: CourierCredentials
          courierInput: CourierCreateOrderInput
        }
      | BookOrderFailure
    > => {
      const order = await loadOrderForCourierFromDb(
        client,
        input.workspaceId,
        input.orderId
      )

      if (!order) {
        return {
          ok: false,
          code: "NOT_FOUND",
          error: "Order not found in this workspace.",
        }
      }

      if (!isBookableOrderStatus(order.status)) {
        return {
          ok: false,
          code: "NOT_BOOKABLE",
          error: `This order cannot be booked with a courier from its current status (${order.status.toLowerCase()}).`,
        }
      }

      if (order.currency.trim().toUpperCase() !== "BDT") {
        return {
          ok: false,
          code: "NOT_BOOKABLE",
          error: "Courier booking is available for BDT orders only.",
        }
      }

      const recipient = {
        name: clean(order.customerName),
        phone:
          clean(input.recipientPhone) || clean(order.customerPhone),
        address:
          clean(input.recipientAddress) || clean(order.customerNotes),
      }

      if (!recipient.name) {
        return {
          ok: false,
          code: "NOT_BOOKABLE",
          error: "Add the customer's name before booking this order.",
        }
      }

      if (!recipient.phone) {
        return {
          ok: false,
          code: "NOT_BOOKABLE",
          error: "Add a recipient phone number before booking this order.",
        }
      }

      if (!recipient.address) {
        return {
          ok: false,
          code: "NOT_BOOKABLE",
          error: "Add a delivery address before booking this order.",
        }
      }

      const integration = await getCourierIntegrationSecretFromDb(
        client,
        input.workspaceId,
        order.storeId,
        providerKey
      )

      if (!integration || !integration.enabled) {
        return {
          ok: false,
          code: "NOT_CONFIGURED",
          error:
            "Courier booking is not enabled for this store. Configure and enable it in the store's courier settings.",
        }
      }

      const missingFields = missingCiphertextFields(providerKey, {
        apiKeyCiphertext: integration.apiKeyCiphertext,
        secretKeyCiphertext: integration.secretKeyCiphertext,
        usernameCiphertext: integration.usernameCiphertext,
        passwordCiphertext: integration.passwordCiphertext,
      })

      if (missingFields.length > 0) {
        return {
          ok: false,
          code: "NOT_CONFIGURED",
          error: `Courier credentials are missing for this store (${credentialFieldsMessage(providerKey, missingFields)}). Re-enter them in the store's courier settings.`,
        }
      }

      const pickupProblem = courierPickupStoreProblem(
        providerKey,
        deps.provider.label,
        integration.pickup.pickupStoreId
      )

      if (pickupProblem) {
        return {
          ok: false,
          code: "NOT_CONFIGURED",
          error: pickupProblem,
        }
      }

      let credentials: CourierCredentials

      try {
        credentials = decryptCourierCredentials({
          provider: providerKey,
          workspaceId: input.workspaceId,
          storeId: order.storeId,
          ciphertexts: {
            apiKeyCiphertext: integration.apiKeyCiphertext,
            secretKeyCiphertext: integration.secretKeyCiphertext,
            usernameCiphertext: integration.usernameCiphertext,
            passwordCiphertext: integration.passwordCiphertext,
          },
        })
      } catch {
        return {
          ok: false,
          code: "ENCRYPTION_UNAVAILABLE",
          error:
            "The stored courier credentials could not be read. Re-enter them in the store's courier settings.",
        }
      }

      const codAmountMinor = computeOrderDueMinor({
        status: order.status,
        paidAt: order.paidAt,
        totalMinor: order.totalMinor,
      })

      const begun = await beginCourierBookingFromDb(client, {
        workspaceId: input.workspaceId,
        storeId: order.storeId,
        orderId: order.id,
        provider: providerKey,
        invoice: order.publicId,
        codAmountMinor,
      })

      if (!begun.ok) {
        return {
          ok: false,
          code:
            begun.reason === "booking_in_progress"
              ? "BOOKING_IN_PROGRESS"
              : "ALREADY_BOOKED",
          error:
            begun.reason === "booking_in_progress"
              ? "A courier booking is already in progress for this order."
              : "This order already has a courier consignment.",
          shipment: begun.shipment,
        }
      }

      const itemDescription = await loadOrderItemDescriptionFromDb(
        client,
        input.workspaceId,
        order.id
      )

      await insertCourierAuditFromDb(client, {
        workspaceId: input.workspaceId,
        actorId: input.actorId ?? null,
        action: "courier.booking_started",
        storeId: order.storeId,
        orderId: order.id,
        consignmentId: begun.shipment.id,
        details: {
          provider: providerKey,
          attempts: begun.shipment.attempts,
          codAmountMinor,
        },
      })

      return {
        ok: true,
        storeId: order.storeId,
        shipmentId: begun.shipment.id,
        shipment: begun.shipment,
        credentials,
        courierInput: {
          invoice: order.publicId,
          recipient,
          codAmountMinor,
          currency: order.currency,
          note: clean(input.note) || null,
          itemDescription,
          pickup: integration.pickup,
        },
      }
    }
  )

  if (!started.ok) {
    return started
  }

  try {
    const consignment = await deps.provider.createOrder(
      started.credentials,
      started.courierInput
    )

    const finished = await deps.run(
      actorContext(input),
      async (client) => {
        const shipment = await completeCourierBookingFromDb(client, {
          workspaceId: input.workspaceId,
          shipmentId: started.shipmentId,
          consignmentId: consignment.consignmentId,
          trackingCode: consignment.trackingCode,
          providerStatus: consignment.providerStatus,
          status: consignment.status ?? "BOOKED",
        })

        if (!shipment) return null

        await insertCourierAuditFromDb(client, {
          workspaceId: input.workspaceId,
          actorId: input.actorId ?? null,
          action: "courier.booked",
          storeId: started.storeId,
          orderId: input.orderId,
          consignmentId: shipment.id,
          details: {
            provider: providerKey,
            consignmentId: consignment.consignmentId,
            trackingCode: consignment.trackingCode,
            status: shipment.status,
          },
        })

        return shipment
      }
    )

    if (!finished) {
      return {
        ok: false,
        code: "PROVIDER_ERROR",
        error:
          "The courier accepted the booking but it could not be recorded. Check the courier portal before retrying.",
        retryable: false,
        shipment: started.shipment,
      }
    }

    return { ok: true, shipment: finished }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Courier booking failed."
    const retryable =
      error instanceof CourierProviderError ? error.retryable : true

    const failed = await deps.run(
      actorContext(input),
      async (client) => {
        const shipment = await failCourierBookingFromDb(client, {
          workspaceId: input.workspaceId,
          shipmentId: started.shipmentId,
          error: message,
        })

        await insertCourierAuditFromDb(client, {
          workspaceId: input.workspaceId,
          actorId: input.actorId ?? null,
          action: "courier.booking_failed",
          storeId: started.storeId,
          orderId: input.orderId,
          consignmentId: started.shipmentId,
          details: {
            provider: providerKey,
            error: message.slice(0, 500),
            retryable,
          },
        })

        return shipment
      }
    )

    return {
      ok: false,
      code: "PROVIDER_ERROR",
      error: message.slice(0, 500),
      retryable,
      shipment: failed ?? started.shipment,
    }
  }
}

export type BulkBookResult = {
  orderId: string
} & BookOrderResult

export async function bulkBookOrders(
  input: {
    workspaceId: string
    orderIds: string[]
    actorId?: string | null
    note?: string | null
    provider?: CourierProviderKey
  },
  deps: CourierDeps
): Promise<{ results: BulkBookResult[]; booked: number; failed: number }> {
  const uniqueIds = [...new Set(input.orderIds)].slice(0, MAX_BULK_BOOKINGS)
  const results: BulkBookResult[] = []

  // Sequential on purpose: each order has its own begin/provider/finish
  // transaction, so one provider refusal becomes a FAILED row while the rest
  // still book, and a burst of parallel calls cannot trip provider rate limits.
  for (const orderId of uniqueIds) {
    const result = await bookOrderCourier(
      {
        workspaceId: input.workspaceId,
        orderId,
        actorId: input.actorId,
        note: input.note,
        provider: input.provider,
      },
      deps
    )
    results.push({ orderId, ...result })
  }

  return {
    results,
    booked: results.filter((result) => result.ok).length,
    failed: results.filter((result) => !result.ok).length,
  }
}

export type SyncStatusResult =
  | { ok: true; shipment: CourierShipmentView; changed: boolean }
  | { ok: false; code: BookErrorCode; error: string; retryable?: boolean }

type SyncStatusFailure = Extract<SyncStatusResult, { ok: false }>

export async function syncCourierStatus(
  input: {
    workspaceId: string
    orderId: string
    actorId?: string | null
  },
  deps: CourierDeps
): Promise<SyncStatusResult> {
  const providerKey = deps.provider.key

  const loaded = await deps.run(
    actorContext(input),
    async (
      client
    ): Promise<
      | {
          ok: true
          shipment: CourierShipmentView
          credentials: CourierCredentials
        }
      | SyncStatusFailure
    > => {
      const shipment = await getCourierShipmentForOrderFromDb(
        client,
        input.workspaceId,
        input.orderId
      )

      if (!shipment) {
        return {
          ok: false,
          code: "NOT_FOUND",
          error: "This order has not been booked with a courier yet.",
        }
      }

      if (shipment.provider !== providerKey) {
        return {
          ok: false,
          code: "NOT_BOOKABLE",
          error: "This consignment belongs to a different courier.",
        }
      }

      if (!shipment.consignmentId && !shipment.trackingCode) {
        return {
          ok: false,
          code: "NOT_BOOKABLE",
          error: "There is no consignment or tracking code to sync yet.",
        }
      }

      const integration = await getCourierIntegrationSecretFromDb(
        client,
        input.workspaceId,
        shipment.storeId,
        providerKey
      )

      if (
        !integration ||
        missingCiphertextFields(providerKey, {
          apiKeyCiphertext: integration.apiKeyCiphertext,
          secretKeyCiphertext: integration.secretKeyCiphertext,
          usernameCiphertext: integration.usernameCiphertext,
          passwordCiphertext: integration.passwordCiphertext,
        }).length > 0
      ) {
        return {
          ok: false,
          code: "NOT_CONFIGURED",
          error:
            "Courier credentials are missing for this store. Re-enter them in the store's courier settings.",
        }
      }

      try {
        return {
          ok: true,
          shipment,
          credentials: decryptCourierCredentials({
            provider: providerKey,
            workspaceId: input.workspaceId,
            storeId: shipment.storeId,
            ciphertexts: {
              apiKeyCiphertext: integration.apiKeyCiphertext,
              secretKeyCiphertext: integration.secretKeyCiphertext,
              usernameCiphertext: integration.usernameCiphertext,
              passwordCiphertext: integration.passwordCiphertext,
            },
          }),
        }
      } catch {
        return {
          ok: false,
          code: "ENCRYPTION_UNAVAILABLE",
          error:
            "The stored courier credentials could not be read. Re-enter them in the store's courier settings.",
        }
      }
    }
  )

  if (!loaded.ok) {
    return loaded
  }

  let status: CourierStatusResult

  try {
    status = await deps.provider.getStatus(loaded.credentials, {
      consignmentId: loaded.shipment.consignmentId,
      trackingCode: loaded.shipment.trackingCode,
    })
  } catch (error) {
    return {
      ok: false,
      code: "PROVIDER_ERROR",
      error:
        error instanceof Error
          ? error.message
          : "Could not read the courier status.",
      retryable:
        error instanceof CourierProviderError ? error.retryable : true,
    }
  }

  const previousStatus = loaded.shipment.status

  const updated = await deps.run(
    actorContext(input),
    async (client) => {
      const shipment = await updateCourierShipmentStatusFromDb(client, {
        workspaceId: input.workspaceId,
        shipmentId: loaded.shipment.id,
        status: status.status,
        providerStatus: status.providerStatus,
      })

      if (!shipment) return null

      await insertCourierAuditFromDb(client, {
        workspaceId: input.workspaceId,
        actorId: input.actorId ?? null,
        action: "courier.status_synced",
        storeId: shipment.storeId,
        orderId: shipment.orderId,
        consignmentId: shipment.id,
        details: {
          provider: providerKey,
          previousStatus,
          status: shipment.status,
          providerStatus: status.providerStatus,
          changed: shipment.status !== previousStatus,
          source: "sync",
        },
      })

      return shipment
    }
  )

  if (!updated) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: "Could not record the courier status update.",
    }
  }

  return {
    ok: true,
    shipment: updated,
    changed: updated.status !== previousStatus,
  }
}
