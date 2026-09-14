"use server"

import { revalidatePath } from "next/cache"

import { createClient } from "@/lib/supabase/server"

/**
 * Acknowledging an alert.
 *
 * The database checks `is_platform_admin()` and requires a reason itself, so this
 * is a thin caller rather than a boundary - and the acknowledgement is what
 * stops the same open alert from being re-notified about by a later review.
 */
export async function acknowledgePlatformAlert(input: {
  alertId: string
  reason: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient()

  const { error } = await supabase.rpc("acknowledge_platform_alert", {
    p_alert_id: input.alertId,
    p_reason: input.reason,
  })

  if (error) {
    console.error("[alerts] could not acknowledge:", error.message)

    return {
      ok: false,
      // The database writes the operator-facing wording ("already
      // acknowledged").
      error:
        error.code === "22023" ? error.message : "Could not acknowledge. Try again.",
    }
  }

  revalidatePath("/admin/alerts")

  return { ok: true }
}
