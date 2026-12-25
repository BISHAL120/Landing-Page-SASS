"use server"

import { revalidatePath } from "next/cache"

import { requirePlatformAdmin } from "@/lib/admin/guard"
import { databaseError } from "@/lib/db/errors"
import { rpc } from "@/lib/db/query"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

export async function acknowledgePlatformAlert(input: {
  alertId: string
  reason: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requirePlatformAdmin()

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        rpc(client, "acknowledge_platform_alert", [
          input.alertId,
          input.reason,
        ])
    )
  } catch (error) {
    const info = databaseError(error)
    console.error("[alerts] could not acknowledge:", info.message)

    return {
      ok: false,
      error:
        info.code === "22023"
          ? info.message
          : "Could not acknowledge. Try again.",
    }
  }

  revalidatePath("/admin/alerts")

  return { ok: true }
}
