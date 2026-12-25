import type { QueryClient } from "../db/query"
import { withServiceTransaction } from "../db/tenant"
import { createLogger } from "../observability/log"
import { getConversionProvider } from "./registry"
import {
  claimDeliveriesFromDb,
  loadDeliveryInput,
  settleDeliveryFromDb,
  type ClaimedDelivery,
} from "./repository"

export type DeliverySummary = {
  claimed: number
  delivered: number
  failed: number
}

async function deliverOne(
  client: QueryClient,
  delivery: ClaimedDelivery
): Promise<boolean> {
  const provider = getConversionProvider(delivery.provider)

  if (!provider) {
    await settleDeliveryFromDb(
      client,
      delivery.delivery_id,
      false,
      `Unknown conversion provider ${delivery.provider}`
    )

    return false
  }

  const loaded = await loadDeliveryInput(client, delivery)

  if (!loaded.ok) {
    await settleDeliveryFromDb(client, delivery.delivery_id, false, loaded.error)
    return false
  }

  const result = await provider.send(loaded.input.credentials, loaded.input.event)

  if (result.ok) {
    await settleDeliveryFromDb(
      client,
      delivery.delivery_id,
      true,
      undefined,
      result.response
    )
    return true
  }

  await settleDeliveryFromDb(client, delivery.delivery_id, false, result.error)
  return false
}

export async function deliverPendingConversionsWith(
  client: QueryClient,
  limit = 20
): Promise<DeliverySummary> {
  const deliveries = await claimDeliveriesFromDb(client, limit)

  if (deliveries.length === 0) {
    return { claimed: 0, delivered: 0, failed: 0 }
  }

  let delivered = 0
  let failed = 0

  for (const delivery of deliveries) {
    if (await deliverOne(client, delivery)) {
      delivered += 1
    } else {
      failed += 1
    }
  }

  return { claimed: deliveries.length, delivered, failed }
}

export async function deliverPendingConversions(limit = 20): Promise<DeliverySummary> {
  try {
    return await withServiceTransaction((client) =>
      deliverPendingConversionsWith(client, limit)
    )
  } catch (error) {
    createLogger({ component: "conversions.delivery" }).failure(
      "delivery sweep skipped",
      error
    )

    return { claimed: 0, delivered: 0, failed: 0 }
  }
}
