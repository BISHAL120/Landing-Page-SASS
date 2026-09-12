"use server"

import { revalidatePath } from "next/cache"

import { requirePlatformAdmin } from "@/lib/admin/guard"
import { createClient } from "@/lib/supabase/server"

/**
 * Admin writes.
 *
 * Unlike the reads, these go through the **operator's own session** rather than
 * the service client. The functions they call check `is_platform_admin()`, which
 * reads `auth.uid()` - a service-role call has none, so it would be refused by
 * the very guard that makes them safe.
 *
 * They are still server actions, so the browser cannot reach the functions
 * without a session that passes that check.
 */

export type AdminResult = { ok: true } | { ok: false; error: string }

export type PlanPriceInput = {
  currency: string
  interval: string
  amountMinor: number
}

/** Feature key to value. `null` is unlimited; omitting a key revokes it. */
export type PlanEntitlementsInput = Record<string, number | boolean | null>

export async function savePlan(input: {
  planId: string
  name: string
  description: string
  sortOrder: number
  prices: PlanPriceInput[]
  entitlements: PlanEntitlementsInput
  applyToSubscribers: boolean
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  if (input.name.trim().length === 0) {
    return { ok: false, error: "A plan needs a name." }
  }

  if (input.prices.length === 0) {
    return { ok: false, error: "A plan needs at least one price." }
  }

  if (input.prices.some((price) => price.amountMinor < 0)) {
    return { ok: false, error: "A price cannot be negative." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_save_plan", {
    p_plan_id: input.planId,
    p_name: input.name.trim(),
    p_description: input.description.trim(),
    p_sort_order: input.sortOrder,
    p_prices: input.prices as never,
    p_entitlements: input.entitlements as never,
    p_apply_to_subscribers: input.applyToSubscribers,
  })

  if (error) {
    // The function raises 22023 with a message written for an operator, so it is
    // passed through rather than replaced with something vaguer.
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to edit plans." }
    }

    console.error("[admin] could not save the plan:", error.message)
    return { ok: false, error: "Could not save the plan. Try again." }
  }

  // A plan change alters what the dashboard and the public pricing page show.
  revalidatePath("/admin/plans")
  revalidatePath("/dashboard")
  revalidatePath("/")

  return { ok: true }
}

export async function saveFeature(input: {
  key: string
  name: string
  description: string
  valueType: string
  unit: string
  isMetered: boolean
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_save_feature", {
    p_key: input.key.trim(),
    p_name: input.name.trim(),
    p_description: input.description.trim(),
    p_value_type: input.valueType,
    p_unit: input.unit.trim(),
    p_is_metered: input.isMetered,
  })

  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "23505" || error.code === "23514") {
      return { ok: false, error: "That feature key is already taken." }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to edit features." }
    }

    console.error("[admin] could not save the feature:", error.message)
    return { ok: false, error: "Could not save the feature. Try again." }
  }

  revalidatePath("/admin/plans")

  return { ok: true }
}
