import type { QueryClient } from "@/lib/db/query"

import {
  consumeAnalyticsRateLimitFromDb,
  recordStorefrontEventsFromDb,
} from "./repository"

export type AnalyticsIngestOutcome =
  | { accepted: number }
  | { accepted: null }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function ingestStorefrontEventBatchWith(
  client: QueryClient,
  input: {
    hostname: string
    address: string
    events: unknown[]
    context: Record<string, unknown>
    limit: number
    windowSeconds: number
  }
): Promise<AnalyticsIngestOutcome> {
  try {
    const allowed = await consumeAnalyticsRateLimitFromDb(client, {
      key: `analytics:${input.hostname}:${input.address}`,
      limit: input.limit,
      windowSeconds: input.windowSeconds,
    })

    if (!allowed) {
      return { accepted: null }
    }
  } catch (error) {
    console.error(
      "[analytics] the rate limiter could not run:",
      errorMessage(error)
    )
    return { accepted: null }
  }

  try {
    const accepted = await recordStorefrontEventsFromDb(client, {
      hostname: input.hostname,
      events: input.events,
      context: input.context,
    })

    return { accepted }
  } catch (error) {
    console.error("[analytics] could not record events:", errorMessage(error))
    return { accepted: null }
  }
}
