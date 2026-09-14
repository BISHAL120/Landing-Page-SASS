"use server"

import { revalidatePath } from "next/cache"

import { requirePlatformAdmin } from "@/lib/admin/guard"
import { createClient } from "@/lib/supabase/server"

/**
 * An operator's retry of a dead-lettered conversion delivery (requirement 19.3).
 *
 * The database checks `is_platform_admin()` itself, so this does not have to be
 * the boundary - but it must still pass the console guard, which is what
 * enforces the aal2 step-up (requirement 19.5) that a database predicate cannot
 * express. It demands a reason like every other operator action, which is what
 * makes the audit row worth reading.
 */
export async function requeueConversionDelivery(input: {
  deliveryId: string
  reason: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("requeue_conversion_delivery", {
    p_delivery_id: input.deliveryId,
    p_reason: input.reason,
  })

  if (error) {
    console.error("[conversions] could not requeue the delivery:", error.message)

    return {
      ok: false,
      // The database writes the operator-facing wording, including "only a
      // failed delivery can be retried".
      error: error.code === "22023" ? error.message : "Could not requeue. Try again.",
    }
  }

  revalidatePath("/admin/conversions")

  return { ok: true }
}
