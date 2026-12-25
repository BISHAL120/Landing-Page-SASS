import { getCurrentUser } from "@/lib/auth/session"
import { withTenantTransaction } from "@/lib/db/tenant"

import {
  getCourierShipmentForOrderFromDb,
  listCourierShipmentsForOrdersFromDb,
  listStoreCourierIntegrationsFromDb,
  type CourierIntegrationView,
  type CourierShipmentView,
} from "./repository"

export type { CourierIntegrationView, CourierShipmentView } from "./repository"

export type CourierSettings = {
  integrations: CourierIntegrationView[]
  error: string | null
}

export type OrderCourierState = {
  shipment: CourierShipmentView | null
  integrations: CourierIntegrationView[]
  error: string | null
}

export async function getStoreCourierSettings(
  workspaceId: string,
  storeId: string
): Promise<CourierSettings> {
  const user = await getCurrentUser()

  if (!user) {
    return { integrations: [], error: "Not authenticated." }
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      async (client) => {
        const integrations = await listStoreCourierIntegrationsFromDb(
          client,
          workspaceId,
          storeId
        )

        return { integrations, error: null }
      }
    )
  } catch (error) {
    console.error(
      "[courier] could not read the store integration:",
      error instanceof Error ? error.message : String(error)
    )
    return { integrations: [], error: "Could not read courier settings." }
  }
}

export async function getOrderCourierState(
  workspaceId: string,
  orderId: string,
  storeId: string | null
): Promise<OrderCourierState> {
  const user = await getCurrentUser()

  if (!user) {
    return { shipment: null, integrations: [], error: "Not authenticated." }
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      async (client) => {
        const [shipment, integrations] = await Promise.all([
          getCourierShipmentForOrderFromDb(client, workspaceId, orderId),
          storeId
            ? listStoreCourierIntegrationsFromDb(client, workspaceId, storeId)
            : Promise.resolve([]),
        ])

        return { shipment, integrations, error: null }
      }
    )
  } catch (error) {
    console.error(
      "[courier] could not read the order courier state:",
      error instanceof Error ? error.message : String(error)
    )
    return {
      shipment: null,
      integrations: [],
      error: "Could not read courier status.",
    }
  }
}

export async function listOrderCourierShipments(
  workspaceId: string,
  orderIds: string[]
): Promise<Record<string, CourierShipmentView>> {
  const user = await getCurrentUser()

  if (!user || orderIds.length === 0) {
    return {}
  }

  try {
    const shipments = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) =>
        listCourierShipmentsForOrdersFromDb(client, workspaceId, orderIds)
    )

    const byOrder: Record<string, CourierShipmentView> = {}
    for (const shipment of shipments) {
      byOrder[shipment.orderId] = shipment
    }

    return byOrder
  } catch {
    return {}
  }
}
