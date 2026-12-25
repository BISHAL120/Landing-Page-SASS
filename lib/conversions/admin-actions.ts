"use server"

import { revalidatePath } from "next/cache"

import { requirePlatformAdmin } from "@/lib/admin/guard"
import { databaseError } from "@/lib/db/errors"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import { requeueConversionDeliveryFromDb } from "./repository"

export async function requeueConversionDelivery(input: {
  deliveryId: string
  reason: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requirePlatformAdmin()

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        requeueConversionDeliveryFromDb(client, {
          deliveryId: input.deliveryId,
          reason: input.reason,
        })
    )
  } catch (error) {
    const info = databaseError(error)
    console.error("[conversions] could not requeue the delivery:", info.message)

    return {
      ok: false,
      error:
        info.code === "22023" ? info.message : "Could not requeue. Try again.",
    }
  }

  revalidatePath("/admin/conversions")

  return { ok: true }
}
