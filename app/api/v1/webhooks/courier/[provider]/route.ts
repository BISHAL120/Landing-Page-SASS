import { NextResponse, type NextRequest } from "next/server"

import { getCourierProvider } from "@/lib/courier/registry"
import type {
  CourierTransactionContext,
  CourierTransactionRunner,
} from "@/lib/courier/types"
import {
  processCourierWebhook,
  verifyCourierWebhookRequest,
  type WebhookProcessResult,
} from "@/lib/courier/webhook"
import { databaseError } from "@/lib/db/errors"
import type { QueryClient } from "@/lib/db/query"
import { withTenantTransaction } from "@/lib/db/tenant"

/**
 * Courier status webhook receiver.
 *
 * Idempotent: the provider event is recorded with a unique (provider, dedupe
 * key) row in the same transaction as the status change, so a retried
 * notification returns 200 without applying anything twice. The shared
 * webhook secret is required; no secret configured means the route is closed.
 */
function serviceRunner(): CourierTransactionRunner {
  return function run<T>(
    context: CourierTransactionContext,
    fn: (client: QueryClient) => Promise<T>
  ): Promise<T> {
    return withTenantTransaction(
      {
        workspaceId: context.workspaceId,
        userId: context.userId,
        actor: context.actor ?? "service",
      },
      (client) => fn(client)
    )
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> }
) {
  const { provider: providerParam } = await context.params
  const provider = getCourierProvider(providerParam)

  if (!provider || !provider.implemented) {
    return NextResponse.json(
      { error: "Unknown courier provider." },
      { status: 404 }
    )
  }

  const auth = verifyCourierWebhookRequest({
    headers: request.headers,
    url: request.url,
  })

  if (!auth.ok) {
    if (!auth.configured) {
      return NextResponse.json(
        { error: "Courier webhook receiver is not configured." },
        { status: 503 }
      )
    }

    return NextResponse.json({ error: "Invalid webhook token." }, { status: 401 })
  }

  const rawBody = await request.text()
  let body: unknown

  try {
    body = JSON.parse(rawBody) as unknown
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 })
  }

  const payloads = Array.isArray(body) ? body : [body]
  const results: Array<Extract<WebhookProcessResult, { ok: true }>> = []

  try {
    for (const payload of payloads) {
      const result = await processCourierWebhook(
        {
          provider: provider.key,
          rawBody:
            payloads.length === 1 ? rawBody : JSON.stringify(payload),
          body: payload,
        },
        { run: serviceRunner() }
      )

      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 })
      }

      results.push(result)
    }
  } catch (error) {
    console.error(
      "[courier] webhook could not be processed:",
      databaseError(error).message
    )
    return NextResponse.json(
      { error: "Could not process the courier webhook." },
      { status: 500 }
    )
  }

  return NextResponse.json({ received: true, results }, { status: 200 })
}
