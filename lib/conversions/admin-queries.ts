import { getCurrentUser } from "@/lib/auth/session"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import {
  listConversionDeliveriesFromDb,
  type ConversionDeliveryPage,
} from "./repository"

export type {
  AdminConversionDelivery,
  ConversionDeliveryPage,
} from "./repository"

export async function listConversionDeliveries({
  status,
  offset = 0,
}: {
  status?: string
  offset?: number
}): Promise<ConversionDeliveryPage> {
  const user = await getCurrentUser()

  if (!user) {
    return {
      deliveries: [],
      total: 0,
      summary: { pending: 0, failed: 0, delivered: 0 },
    }
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => listConversionDeliveriesFromDb(client, { status, offset })
    )
  } catch {
    return {
      deliveries: [],
      total: 0,
      summary: { pending: 0, failed: 0, delivered: 0 },
    }
  }
}
