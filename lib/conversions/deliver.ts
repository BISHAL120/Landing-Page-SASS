import { createLogger } from "../observability/log"
import { createServiceClient } from "../supabase/service"
import { getConversionProvider } from "./registry"
import {
  claimDeliveries,
  loadDeliveryInput,
  settleDelivery,
  type ClaimedDelivery,
  type ConversionsClient,
} from "./store"

/**
 * The delivery loop (requirement 18.4).
 *
 * Claims a batch of due deliveries and sends each one through its provider.
 * Never throws: a provider outage is a failed delivery, not a failed batch, and
 * the retry that matters is the one the database owns. A delivery that succeeds
 * here is done; one that fails goes back to PENDING with a backoff, or to
 * FAILED once its attempts are spent, where an operator can requeue it.
 */

export type DeliverySummary = {
  claimed: number
  delivered: number
  failed: number
}

async function deliverOne(
  client: ConversionsClient,
  delivery: ClaimedDelivery
): Promise<boolean> {
  const provider = getConversionProvider(delivery.provider)

  if (!provider) {
    // A row for a provider this deployment does not have: a rollout gap, not a
    // transient fault. Settled as failed so it stops consuming attempts.
    await settleDelivery(
      client,
      delivery.delivery_id,
      false,
      `Unknown conversion provider ${delivery.provider}`
    )

    return false
  }

  const loaded = await loadDeliveryInput(client, delivery)

  if (!loaded.ok) {
    await settleDelivery(client, delivery.delivery_id, false, loaded.error)
    return false
  }

  const result = await provider.send(loaded.input.credentials, loaded.input.event)

  if (result.ok) {
    await settleDelivery(client, delivery.delivery_id, true, undefined, result.response)
    return true
  }

  await settleDelivery(client, delivery.delivery_id, false, result.error)
  return false
}

/**
 * Drains what is due, with a client the caller already holds.
 *
 * The queue consumer passes the client it built from its own bindings, so the
 * delivery runs inside the Worker that already exists rather than a second
 * process that would need the same credentials configured twice.
 */
export async function deliverPendingConversionsWith(
  client: ConversionsClient,
  limit = 20
): Promise<DeliverySummary> {
  const deliveries = await claimDeliveries(client, limit)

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

/**
 * The maintenance-sweep entry point.
 *
 * Called from the scheduled sweep, which is the backstop: a conversion whose
 * prompt delivery failed or was never attempted is still PENDING and this finds
 * it. Failure never propagates - the storefront, the checkout and the payment
 * path must not care that an ad provider is slow.
 */
export async function deliverPendingConversions(limit = 20): Promise<DeliverySummary> {
  try {
    const client = createServiceClient() as ConversionsClient

    return await deliverPendingConversionsWith(client, limit)
  } catch (error) {
    createLogger({ component: "conversions.delivery" }).failure(
      "delivery sweep skipped",
      error
    )

    return { claimed: 0, delivered: 0, failed: 0 }
  }
}
