"use server"

import { revalidatePath } from "next/cache"

import { databaseError } from "@/lib/db/errors"
import type { QueryClient } from "@/lib/db/query"
import { withTenantTransaction } from "@/lib/db/tenant"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

import {
  bookOrderCourier,
  bulkBookOrders,
  MAX_BULK_BOOKINGS,
  syncCourierStatus,
  type BookErrorCode,
  type BookOrderResult,
  type BulkBookResult,
  type SyncStatusResult,
} from "./booking"
import {
  courierPickupStoreProblem,
  credentialFieldsMessage,
  decryptCourierCredentials,
  missingCiphertextFields,
  missingCredentialFields,
  type CourierCredentialField,
} from "./credentials"
import {
  courierEncryptionKeyConfigured,
  encryptCourierSecret,
} from "./crypto"
import {
  COURIER_PROVIDER_NAMES,
  getCourierProvider,
  isCourierProviderKey,
  pickEnabledCourierProvider,
} from "./registry"
import {
  DEFAULT_COURIER_PROVIDER,
  getCourierIntegrationSecretFromDb,
  getCourierShipmentForOrderFromDb,
  insertCourierAuditFromDb,
  listStoreCourierIntegrationsFromDb,
  loadOrderForCourierFromDb,
  markCourierIntegrationVerifiedFromDb,
  removeCourierIntegrationFromDb,
  saveCourierIntegrationFromDb,
} from "./repository"
import type {
  CourierPickup,
  CourierProviderKey,
  CourierTransactionContext,
  CourierTransactionRunner,
} from "./types"

export type CourierActionResult =
  | { ok: true; message: string }
  | { ok: false; error: string }

const CREDENTIAL_FIELDS: readonly CourierCredentialField[] = [
  "apiKey",
  "secretKey",
  "username",
  "password",
]

function normalizeProviderKey(
  value: string | null | undefined
): CourierProviderKey | null {
  if (!value) return DEFAULT_COURIER_PROVIDER
  const normalized = value.trim().toUpperCase()
  return isCourierProviderKey(normalized)
    ? (normalized as CourierProviderKey)
    : null
}

function providerName(key: CourierProviderKey): string {
  return COURIER_PROVIDER_NAMES[key]
}

function serviceRunner(): CourierTransactionRunner {
  return function run<T>(
    context: CourierTransactionContext,
    fn: (client: QueryClient) => Promise<T>
  ): Promise<T> {
    return withTenantTransaction(
      {
        workspaceId: context.workspaceId,
        userId: context.userId,
        actor: context.actor ?? "service",
      },
      (client) => fn(client)
    )
  }
}

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ""
  return trimmed.length === 0 ? null : trimmed
}

export async function saveCourierIntegration(input: {
  workspaceSlug: string
  storeId: string
  provider?: string
  enabled: boolean
  apiKey: string
  secretKey?: string
  username?: string
  password?: string
  pickupStoreId?: string
  pickupAddress?: string
  pickupPhone?: string
}): Promise<CourierActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "integration.manage"
  )

  const providerKey = normalizeProviderKey(input.provider)
  if (!providerKey) {
    return { ok: false, error: "Unknown courier provider." }
  }

  const provider = getCourierProvider(providerKey)
  if (!provider?.implemented) {
    return { ok: false, error: "This courier provider is not available." }
  }

  const name = providerName(providerKey)
  const provided: Record<CourierCredentialField, string> = {
    apiKey: input.apiKey?.trim() ?? "",
    secretKey: input.secretKey?.trim() ?? "",
    username: input.username?.trim() ?? "",
    password: input.password?.trim() ?? "",
  }
  const replacingCredentials = CREDENTIAL_FIELDS.some(
    (field) => provided[field].length > 0
  )

  if (replacingCredentials) {
    const missing = missingCredentialFields(providerKey, provided)
    if (missing.length > 0) {
      return {
        ok: false,
        error: `Enter the ${name} ${credentialFieldsMessage(providerKey, missing)}.`,
      }
    }
  }

  let ciphertexts: {
    apiKeyCiphertext: string | null
    secretKeyCiphertext: string | null
    usernameCiphertext: string | null
    passwordCiphertext: string | null
  } = {
    apiKeyCiphertext: null,
    secretKeyCiphertext: null,
    usernameCiphertext: null,
    passwordCiphertext: null,
  }

  if (replacingCredentials) {
    if (!courierEncryptionKeyConfigured()) {
      return {
        ok: false,
        error:
          "Courier credentials are not available right now. An administrator must set COURIER_ENCRYPTION_KEY.",
      }
    }

    try {
      const scope = {
        workspaceId: workspace.id,
        storeId: input.storeId,
        provider: providerKey,
      }
      ciphertexts = {
        apiKeyCiphertext: provided.apiKey
          ? encryptCourierSecret(provided.apiKey, scope)
          : null,
        secretKeyCiphertext: provided.secretKey
          ? encryptCourierSecret(provided.secretKey, scope)
          : null,
        usernameCiphertext: provided.username
          ? encryptCourierSecret(provided.username, scope)
          : null,
        passwordCiphertext: provided.password
          ? encryptCourierSecret(provided.password, scope)
          : null,
      }
    } catch (error) {
      console.error(
        "[courier] could not encrypt credentials:",
        error instanceof Error ? error.message : String(error)
      )
      return { ok: false, error: "Could not store the courier credentials." }
    }
  }

  const pickup: CourierPickup = {
    pickupStoreId: clean(input.pickupStoreId),
    pickupAddress: clean(input.pickupAddress),
    pickupPhone: clean(input.pickupPhone),
  }

  if (input.enabled) {
    const pickupProblem = courierPickupStoreProblem(
      providerKey,
      name,
      pickup.pickupStoreId
    )
    if (pickupProblem) {
      return { ok: false, error: pickupProblem }
    }
  }

  try {
    await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "service" },
      async (client) => {
        const existing = await getCourierIntegrationSecretFromDb(
          client,
          workspace.id,
          input.storeId,
          providerKey
        )

        if (replacingCredentials === false && input.enabled) {
          const hasStored =
            existing !== null &&
            missingCiphertextFields(providerKey, {
              apiKeyCiphertext: existing.apiKeyCiphertext,
              secretKeyCiphertext: existing.secretKeyCiphertext,
              usernameCiphertext: existing.usernameCiphertext,
              passwordCiphertext: existing.passwordCiphertext,
            }).length === 0

          if (!hasStored) {
            throw new Error(
              `Enter the ${name} credentials before enabling courier booking.`
            )
          }
        }

        await saveCourierIntegrationFromDb(client, {
          workspaceId: workspace.id,
          storeId: input.storeId,
          provider: providerKey,
          enabled: input.enabled,
          replaceCredentials: replacingCredentials,
          apiKeyCiphertext: ciphertexts.apiKeyCiphertext,
          secretKeyCiphertext: ciphertexts.secretKeyCiphertext,
          usernameCiphertext: ciphertexts.usernameCiphertext,
          passwordCiphertext: ciphertexts.passwordCiphertext,
          pickup,
          actorId: user.id,
        })
      }
    )
  } catch (error) {
    const info = databaseError(error)
    const friendly =
      info.code === "23514"
        ? `Enter the ${name} credentials before enabling courier booking.`
        : info.code === "22023" || info.code === "42501"
          ? info.message
          : "Could not save the courier settings. Try again."

    console.error("[courier] could not save the integration:", info.message)
    return { ok: false, error: friendly }
  }

  revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}/courier`)
  revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}`)
  revalidatePath("/dashboard")

  return { ok: true, message: "Courier settings saved." }
}

export async function removeCourierIntegration(input: {
  workspaceSlug: string
  storeId: string
  provider?: string
}): Promise<CourierActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "integration.manage"
  )

  const providerKey = normalizeProviderKey(input.provider)
  if (!providerKey) {
    return { ok: false, error: "Unknown courier provider." }
  }

  try {
    await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "service" },
      async (client) => {
        await removeCourierIntegrationFromDb(
          client,
          workspace.id,
          input.storeId,
          providerKey,
          user.id
        )
      }
    )
  } catch (error) {
    console.error(
      "[courier] could not remove the integration:",
      databaseError(error).message
    )
    return { ok: false, error: "Could not remove the courier settings. Try again." }
  }

  revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}/courier`)
  revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}`)
  revalidatePath("/dashboard")

  return { ok: true, message: "Courier settings removed." }
}

type ProviderResolution =
  | { ok: true; providerKey: CourierProviderKey }
  | { ok: false; code: BookErrorCode; error: string }

async function resolveOrderProvider(input: {
  workspaceId: string
  userId: string
  orderId: string
  requestedProvider?: string | null
}): Promise<ProviderResolution> {
  let requested: CourierProviderKey | null = null

  if (input.requestedProvider) {
    requested = normalizeProviderKey(input.requestedProvider)
    if (!requested) {
      return {
        ok: false,
        code: "PROVIDER_ERROR",
        error: "Unknown courier provider.",
      }
    }
  }

  return withTenantTransaction(
    {
      userId: input.userId,
      workspaceId: input.workspaceId,
      actor: "service",
    },
    async (client): Promise<ProviderResolution> => {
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

      const shipment = await getCourierShipmentForOrderFromDb(
        client,
        input.workspaceId,
        order.id
      )
      const integrations = await listStoreCourierIntegrationsFromDb(
        client,
        input.workspaceId,
        order.storeId
      )

      const providerKey =
        requested ??
        shipment?.provider ??
        pickEnabledCourierProvider(integrations) ??
        DEFAULT_COURIER_PROVIDER
      const provider = getCourierProvider(providerKey)

      if (!provider?.implemented) {
        return {
          ok: false,
          code: "PROVIDER_ERROR",
          error: "This courier provider is not available.",
        }
      }

      return { ok: true, providerKey }
    }
  )
}

export async function bookOrderWithCourier(input: {
  workspaceSlug: string
  orderId: string
  provider?: string
  recipientAddress?: string
  recipientPhone?: string
  note?: string
}): Promise<BookOrderResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "order.manage"
  )

  const resolution = await resolveOrderProvider({
    workspaceId: workspace.id,
    userId: user.id,
    orderId: input.orderId,
    requestedProvider: input.provider,
  })

  if (!resolution.ok) {
    return resolution
  }

  const provider = getCourierProvider(resolution.providerKey)

  if (!provider?.implemented) {
    return {
      ok: false,
      code: "PROVIDER_ERROR",
      error: "This courier provider is not available.",
    }
  }

  const result = await bookOrderCourier(
    {
      workspaceId: workspace.id,
      orderId: input.orderId,
      actorId: user.id,
      provider: resolution.providerKey,
      recipientAddress: input.recipientAddress,
      recipientPhone: input.recipientPhone,
      note: input.note,
    },
    { run: serviceRunner(), provider }
  )

  if (result.ok) {
    revalidatePath(`/dashboard/${input.workspaceSlug}/orders/${input.orderId}`)
    revalidatePath(`/dashboard/${input.workspaceSlug}/orders`)
    revalidatePath("/dashboard")
  }

  return result
}

export type BulkBookActionResults = {
  ok: true
  booked: number
  failed: number
  results: Array<{
    orderId: string
    ok: boolean
    error?: string
    code?: string
  }>
} | { ok: false; error: string }

export async function bulkBookOrdersWithCourier(input: {
  workspaceSlug: string
  orderIds: string[]
  provider?: string
}): Promise<BulkBookActionResults> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "order.manage"
  )

  let requested: CourierProviderKey | null = null

  if (input.provider) {
    requested = normalizeProviderKey(input.provider)
    if (!requested) {
      return { ok: false, error: "Unknown courier provider." }
    }
  }

  const orderIds = Array.isArray(input.orderIds)
    ? input.orderIds.filter((id): id is string => typeof id === "string")
    : []

  if (orderIds.length === 0) {
    return { ok: false, error: "Select at least one order to book." }
  }

  const uniqueIds = [...new Set(orderIds)].slice(0, MAX_BULK_BOOKINGS)

  const resolved = await withTenantTransaction(
    { userId: user.id, workspaceId: workspace.id, actor: "service" },
    async (client) => {
      const map = new Map<
        string,
        | { ok: true; providerKey: CourierProviderKey }
        | { ok: false; code: BookErrorCode; error: string }
      >()

      for (const orderId of uniqueIds) {
        const order = await loadOrderForCourierFromDb(
          client,
          workspace.id,
          orderId
        )

        if (!order) {
          map.set(orderId, {
            ok: false,
            code: "NOT_FOUND",
            error: "Order not found in this workspace.",
          })
          continue
        }

        const shipment = await getCourierShipmentForOrderFromDb(
          client,
          workspace.id,
          order.id
        )
        const integrations = await listStoreCourierIntegrationsFromDb(
          client,
          workspace.id,
          order.storeId
        )
        const providerKey =
          requested ??
          shipment?.provider ??
          pickEnabledCourierProvider(integrations) ??
          DEFAULT_COURIER_PROVIDER
        const provider = getCourierProvider(providerKey)

        if (!provider?.implemented) {
          map.set(orderId, {
            ok: false,
            code: "PROVIDER_ERROR",
            error: "This courier provider is not available.",
          })
          continue
        }

        map.set(orderId, { ok: true, providerKey })
      }

      return map
    }
  )

  const groups = new Map<CourierProviderKey, string[]>()

  for (const orderId of uniqueIds) {
    const entry = resolved.get(orderId)
    if (entry?.ok) {
      const list = groups.get(entry.providerKey) ?? []
      list.push(orderId)
      groups.set(entry.providerKey, list)
    }
  }

  const byOrderId = new Map<string, BulkBookResult>()

  for (const [providerKey, ids] of groups) {
    const provider = getCourierProvider(providerKey)

    if (!provider?.implemented) continue

    const bulk = await bulkBookOrders(
      {
        workspaceId: workspace.id,
        orderIds: ids,
        actorId: user.id,
        provider: providerKey,
      },
      { run: serviceRunner(), provider }
    )

    for (const result of bulk.results) {
      byOrderId.set(result.orderId, result)
    }
  }

  const results: BulkBookResult[] = uniqueIds.map((orderId) => {
    const completed = byOrderId.get(orderId)
    if (completed) return completed

    const entry = resolved.get(orderId)

    if (entry && !entry.ok) {
      return {
        orderId,
        ok: false,
        code: entry.code,
        error: entry.error,
      }
    }

    return {
      orderId,
      ok: false,
      code: "PROVIDER_ERROR",
      error: "Could not book this order with a courier.",
    }
  })

  revalidatePath(`/dashboard/${input.workspaceSlug}/orders`)
  revalidatePath("/dashboard")

  return {
    ok: true,
    booked: results.filter((result) => result.ok).length,
    failed: results.filter((result) => !result.ok).length,
    results: results.map((result) =>
      result.ok
        ? { orderId: result.orderId, ok: true }
        : {
            orderId: result.orderId,
            ok: false,
            error: result.error,
            code: result.code,
          }
    ),
  }
}

export async function syncOrderCourierStatusAction(input: {
  workspaceSlug: string
  orderId: string
}): Promise<SyncStatusResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "order.manage"
  )

  const shipment = await withTenantTransaction(
    { userId: user.id, workspaceId: workspace.id, actor: "service" },
    (client) =>
      getCourierShipmentForOrderFromDb(client, workspace.id, input.orderId)
  )

  if (!shipment) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: "This order has not been booked with a courier yet.",
    }
  }

  const provider = getCourierProvider(shipment.provider)

  if (!provider?.implemented) {
    return {
      ok: false,
      code: "NOT_CONFIGURED",
      error: "This consignment's courier provider is not available.",
    }
  }

  const result = await syncCourierStatus(
    {
      workspaceId: workspace.id,
      orderId: input.orderId,
      actorId: user.id,
    },
    { run: serviceRunner(), provider }
  )

  if (result.ok) {
    revalidatePath(`/dashboard/${input.workspaceSlug}/orders/${input.orderId}`)
    revalidatePath(`/dashboard/${input.workspaceSlug}/orders`)
  }

  return result
}

export type BalanceActionResult =
  | { ok: true; balance: number }
  | { ok: false; error: string }

export async function checkCourierBalanceAction(input: {
  workspaceSlug: string
  storeId: string
  provider?: string
}): Promise<BalanceActionResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "integration.manage"
  )

  const providerKey = normalizeProviderKey(input.provider)
  if (!providerKey) {
    return { ok: false, error: "Unknown courier provider." }
  }

  const provider = getCourierProvider(providerKey)

  if (!provider?.implemented) {
    return { ok: false, error: "Courier provider is not available." }
  }

  const name = providerName(providerKey)

  const secret = await withTenantTransaction(
    { userId: user.id, workspaceId: workspace.id, actor: "service" },
    (client) =>
      getCourierIntegrationSecretFromDb(
        client,
        workspace.id,
        input.storeId,
        provider.key
      )
  )

  if (
    !secret ||
    missingCiphertextFields(providerKey, {
      apiKeyCiphertext: secret.apiKeyCiphertext,
      secretKeyCiphertext: secret.secretKeyCiphertext,
      usernameCiphertext: secret.usernameCiphertext,
      passwordCiphertext: secret.passwordCiphertext,
    }).length > 0
  ) {
    return {
      ok: false,
      error: `Save the ${name} credentials first.`,
    }
  }

  let credentials

  try {
    credentials = decryptCourierCredentials({
      provider: providerKey,
      workspaceId: workspace.id,
      storeId: input.storeId,
      ciphertexts: {
        apiKeyCiphertext: secret.apiKeyCiphertext,
        secretKeyCiphertext: secret.secretKeyCiphertext,
        usernameCiphertext: secret.usernameCiphertext,
        passwordCiphertext: secret.passwordCiphertext,
      },
    })
  } catch {
    return {
      ok: false,
      error:
        "The stored courier credentials could not be read. Re-enter them.",
    }
  }

  try {
    const balance = await provider.getBalance(credentials)

    await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "service" },
      async (client) => {
        await markCourierIntegrationVerifiedFromDb(client, {
          workspaceId: workspace.id,
          storeId: input.storeId,
          provider: provider.key,
          ok: true,
        })

        await insertCourierAuditFromDb(client, {
          workspaceId: workspace.id,
          actorId: user.id,
          action: "courier.balance_checked",
          storeId: input.storeId,
          details: { provider: provider.key, ok: true },
        })
      }
    )

    revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}/courier`)

    return { ok: true, balance: balance.currentBalance }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : `Could not reach ${name}.`

    try {
      await withTenantTransaction(
        { userId: user.id, workspaceId: workspace.id, actor: "service" },
        async (client) => {
          await markCourierIntegrationVerifiedFromDb(client, {
            workspaceId: workspace.id,
            storeId: input.storeId,
            provider: provider.key,
            ok: false,
            error: message,
          })

          await insertCourierAuditFromDb(client, {
            workspaceId: workspace.id,
            actorId: user.id,
            action: "courier.balance_checked",
            storeId: input.storeId,
            details: { provider: provider.key, ok: false, error: message.slice(0, 500) },
          })
        }
      )
    } catch {
      // The verification status is advisory; the provider error is what matters.
    }

    revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}/courier`)

    return { ok: false, error: message.slice(0, 500) }
  }
}
