"use server"

import { revalidatePath, revalidateTag } from "next/cache"

import { databaseError } from "@/lib/db/errors"
import { withServiceTransaction, withTenantTransaction } from "@/lib/db/tenant"
import { STOREFRONT_CACHE_TAG } from "@/lib/storefront/resolve"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

import { decryptConversionToken, encryptConversionToken } from "./crypto"
import { getConversionProvider } from "./registry"
import {
  getConversionIntegrationSecretFromDb,
  markStoreConversionIntegrationVerifiedFromDb,
  removeStoreConversionIntegrationFromDb,
  saveStoreConversionIntegrationFromDb,
} from "./repository"
import type { ConversionSend } from "./types"

export type IntegrationResult =
  | { ok: true; message: string }
  | { ok: false; error: string }

function revalidateStorefront(workspaceSlug: string, storeId: string): void {
  revalidatePath(`/dashboard/${workspaceSlug}/stores/${storeId}/integrations`)
  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })
}

export async function saveConversionIntegration(input: {
  workspaceSlug: string
  storeId: string
  pixelId: string
  testEventCode: string
  enabled: boolean
  token: string
  clearToken?: boolean
}): Promise<IntegrationResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "integration.manage"
  )

  const replacing = input.clearToken === true || input.token.trim().length > 0

  let ciphertext: string | null = null
  let hint: string | null = null

  if (input.token.trim().length > 0 && !input.clearToken) {
    if (process.env.CONVERSION_TOKEN_KEY?.trim()) {
      const sealed = await encryptConversionToken(input.token.trim())
      ciphertext = sealed.ciphertext
      hint = sealed.hint
    } else {
      return {
        ok: false,
        error:
          "Conversion tracking is not available right now. An administrator must set CONVERSION_TOKEN_KEY.",
      }
    }
  }

  try {
    await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        saveStoreConversionIntegrationFromDb(client, {
          storeId: input.storeId,
          pixelId: input.pixelId,
          testEventCode: input.testEventCode,
          enabled: input.enabled,
          replaceToken: replacing,
          ...(ciphertext === null ? {} : { tokenCiphertext: ciphertext }),
          ...(hint === null ? {} : { tokenHint: hint }),
        })
    )
  } catch (error) {
    const info = databaseError(error)
    console.error("[conversions] could not save the integration:", info.message)

    return {
      ok: false,
      error:
        info.code === "22023" || info.code === "42501"
          ? info.message
          : "Could not save. Try again.",
    }
  }

  revalidateStorefront(input.workspaceSlug, input.storeId)

  return { ok: true, message: "Conversion tracking saved." }
}

export async function removeConversionIntegration(input: {
  workspaceSlug: string
  storeId: string
}): Promise<IntegrationResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "integration.manage"
  )

  try {
    await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) => removeStoreConversionIntegrationFromDb(client, input.storeId)
    )
  } catch (error) {
    console.error(
      "[conversions] could not remove the integration:",
      databaseError(error).message
    )
    return { ok: false, error: "Could not remove. Try again." }
  }

  revalidateStorefront(input.workspaceSlug, input.storeId)

  return { ok: true, message: "Conversion tracking removed." }
}

export async function verifyConversionIntegration(input: {
  workspaceSlug: string
  storeId: string
}): Promise<IntegrationResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "integration.manage"
  )

  const provider = getConversionProvider("META")

  if (!provider) {
    return { ok: false, error: "Meta tracking is not available." }
  }

  let secret: Awaited<ReturnType<typeof getConversionIntegrationSecretFromDb>>

  try {
    secret = await withServiceTransaction(
      (client) => getConversionIntegrationSecretFromDb(client, input.storeId),
      { workspaceId: workspace.id }
    )
  } catch (error) {
    console.error(
      "[conversions] could not read the integration secret:",
      databaseError(error).message
    )
    secret = null
  }

  if (!secret?.pixel_id || !secret.token_ciphertext) {
    return { ok: false, error: "Add a Pixel id and an access token first." }
  }

  let token: string

  try {
    token = await decryptConversionToken(secret.token_ciphertext)
  } catch {
    return { ok: false, error: "The stored access token could not be read." }
  }

  const event: ConversionSend = {
    eventId: `verify:${crypto.randomUUID()}`,
    name: "PAGE_VIEW",
    occurredAt: new Date(),
    sourceUrl: null,
    valueMinor: null,
    currency: null,
    orderId: null,
    userData: {},
  }

  const result = await provider.send(
    {
      pixelId: secret.pixel_id,
      token,
      testEventCode: secret.test_event_code ?? null,
    },
    event
  )

  try {
    await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        markStoreConversionIntegrationVerifiedFromDb(client, {
          storeId: input.storeId,
          ok: result.ok,
          ...(result.ok ? {} : { error: result.error }),
        })
    )
  } catch (error) {
    console.error(
      "[conversions] could not record the verification:",
      databaseError(error).message
    )
  }

  revalidateStorefront(input.workspaceSlug, input.storeId)

  return result.ok
    ? { ok: true, message: "Meta accepted the test event." }
    : { ok: false, error: result.error }
}
