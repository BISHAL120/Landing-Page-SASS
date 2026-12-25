import { getCurrentUser } from "@/lib/auth/session"
import { withTenantTransaction } from "@/lib/db/tenant"

import {
  getConversionIntegrationFromDb,
  type ConversionSettings,
} from "./repository"

export type {
  ConversionDeliveryView,
  ConversionIntegrationView,
  ConversionSettings,
} from "./repository"

export async function getConversionIntegration(
  storeId: string
): Promise<ConversionSettings> {
  const user = await getCurrentUser()

  if (!user) {
    return {
      integration: null,
      deliveries: [],
      error: "Not authenticated.",
    }
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, actor: "user" },
      (client) => getConversionIntegrationFromDb(client, storeId)
    )
  } catch (error) {
    return {
      integration: null,
      deliveries: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
