"use server"

import { revalidatePath, revalidateTag } from "next/cache"

import { STOREFRONT_CACHE_TAG } from "@/lib/storefront/resolve"
import { createClient } from "@/lib/supabase/server"
import { createServiceClient } from "@/lib/supabase/service"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

import { decryptConversionToken, encryptConversionToken } from "./crypto"
import { getConversionProvider } from "./registry"
import type { ConversionSend } from "./types"

/**
 * Configuring a store's Meta conversion tracking.
 *
 * The token is encrypted here before it is stored, and is never read back into
 * a response: the form may write it, and after that the dashboard shows only the
 * hint. `verifyConversionIntegration` is the one place the token is decrypted on
 * a merchant's behalf, and it does so to send a test event, not to return it.
 */

export type IntegrationResult =
  | { ok: true; message: string }
  | { ok: false; error: string }

function revalidateStorefront(workspaceSlug: string, storeId: string): void {
  revalidatePath(`/dashboard/${workspaceSlug}/stores/${storeId}/integrations`)
  // The storefront resolver is cached and carries the Pixel id, so a change has
  // to invalidate it or the page keeps the old configuration for its TTL.
  // `revalidateTag` with an explicit zero expiry, not `updateTag`: the resolver
  // is cached with `unstable_cache`, which only `revalidateTag` invalidates.
  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })
}

export async function saveConversionIntegration(input: {
  workspaceSlug: string
  storeId: string
  pixelId: string
  testEventCode: string
  enabled: boolean
  /** A newly entered token. Blank leaves the stored one untouched. */
  token: string
  clearToken?: boolean
}): Promise<IntegrationResult> {
  await requireWorkspaceBySlug(input.workspaceSlug, "integration.manage")

  const replacing = input.clearToken === true || input.token.trim().length > 0

  let ciphertext: string | null = null
  let hint: string | null = null

  if (input.token.trim().length > 0 && !input.clearToken) {
    if (process.env.CONVERSION_TOKEN_KEY?.trim()) {
      const sealed = await encryptConversionToken(input.token.trim())
      ciphertext = sealed.ciphertext
      hint = sealed.hint
    } else {
      // Encrypting is impossible without the key, and storing the token in the
      // clear is not an option, so the save fails loudly instead.
      return {
        ok: false,
        error:
          "Conversion tracking is not available right now. An administrator must set CONVERSION_TOKEN_KEY.",
      }
    }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("save_store_conversion_integration", {
    target_store_id: input.storeId,
    p_pixel_id: input.pixelId,
    p_test_event_code: input.testEventCode,
    p_enabled: input.enabled,
    p_replace_token: replacing,
    p_token_ciphertext: ciphertext ?? undefined,
    p_token_hint: hint ?? undefined,
  })

  if (error) {
    console.error("[conversions] could not save the integration:", error.message)

    // The database writes the merchant-facing wording for a validation failure.
    return {
      ok: false,
      // 22023 is a validation message and 42501 is the plan gate; both are
      // written for the merchant, so both are passed through.
      error:
        error.code === "22023" || error.code === "42501"
          ? error.message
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
  await requireWorkspaceBySlug(input.workspaceSlug, "integration.manage")

  const supabase = await createClient()

  const { error } = await supabase.rpc("remove_store_conversion_integration", {
    target_store_id: input.storeId,
  })

  if (error) {
    console.error("[conversions] could not remove the integration:", error.message)
    return { ok: false, error: "Could not remove. Try again." }
  }

  revalidateStorefront(input.workspaceSlug, input.storeId)

  return { ok: true, message: "Conversion tracking removed." }
}

/**
 * Sends a test event and records the outcome.
 *
 * Reads the token through the service role because the column is not granted to
 * a merchant - after the membership check above, which is what makes that safe.
 * Meta accepts the event even under a test code, so a success here means the
 * Pixel id and token are both valid.
 */
export async function verifyConversionIntegration(input: {
  workspaceSlug: string
  storeId: string
}): Promise<IntegrationResult> {
  await requireWorkspaceBySlug(input.workspaceSlug, "integration.manage")

  const provider = getConversionProvider("META")

  if (!provider) {
    return { ok: false, error: "Meta tracking is not available." }
  }

  const service = createServiceClient()

  const { data: secrets } = await service.rpc("conversion_integration_secret", {
    target_store_id: input.storeId,
  })

  const secret = (secrets ?? [])[0]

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

  const supabase = await createClient()

  await supabase.rpc("mark_store_conversion_integration_verified", {
    target_store_id: input.storeId,
    p_ok: result.ok,
    p_error: result.ok ? undefined : result.error,
  })

  revalidateStorefront(input.workspaceSlug, input.storeId)

  return result.ok
    ? { ok: true, message: "Meta accepted the test event." }
    : { ok: false, error: result.error }
}
