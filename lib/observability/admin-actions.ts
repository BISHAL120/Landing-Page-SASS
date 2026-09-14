"use server"

import { revalidatePath } from "next/cache"

import { requirePlatformAdmin } from "@/lib/admin/guard"
import { createClient } from "@/lib/supabase/server"

/**
 * Acknowledging an alert.
 *
 * The database checks `is_platform_admin()` and requires a reason itself, but the
 * console guard is still called here: it is what enforces the aal2 step-up
 * (requirement 19.5), which a database predicate cannot express.
 */
export async function acknowledgePlatformAlert(input: {
  alertId: string
  reason: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  await requirePlatformAdmin()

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
