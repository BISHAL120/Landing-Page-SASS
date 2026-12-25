import { NextResponse, type NextRequest } from "next/server"

import { clientAddress } from "@/lib/analytics/request"
import { consumeCheckoutAttemptFromDb } from "@/lib/commerce/payments"
import { withServiceTransaction } from "@/lib/db/tenant"
import { incompleteOrderCaptureSchema } from "@/lib/offers/incomplete"
import { recordIncompleteOrderFromDb } from "@/lib/offers/repository"
import { normalizeHost } from "@/lib/storefront/host"
import { resolveStorefront } from "@/lib/storefront/resolve"

/**
 * Captures a half-filled checkout (valid name + phone) before payment.
 *
 * Public, like the order endpoint: the store is identified from the Host
 * header, never from the body. The payload carries no payment data, and
 * (store_id, phone, captured_day) uniqueness in the database collapses repeated
 * debounced calls from the same shopper on the same Dhaka day into one row.
 */

const RATE_LIMIT = 60
const RATE_WINDOW_SECONDS = 60

export async function POST(request: NextRequest) {
  const host = normalizeHost(request.headers.get("host") ?? "")
  const resolved = await resolveStorefront(host)

  if (!resolved) {
    return NextResponse.json(
      { code: "STORE_NOT_AVAILABLE", message: "This store is not available." },
      { status: 404 }
    )
  }

  let body: unknown

  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { code: "INVALID_REQUEST", message: "We could not read that request." },
      { status: 400 }
    )
  }

  const parsed = incompleteOrderCaptureSchema.safeParse(body)

  if (!parsed.success) {
    return NextResponse.json(
      {
        code: "INVALID_REQUEST",
        message: parsed.error.issues[0]?.message ?? "Check the details.",
      },
      { status: 400 }
    )
  }

  try {
    const allowed = await withServiceTransaction(
      (client) =>
        consumeCheckoutAttemptFromDb(
          client,
          `incomplete:${resolved.storeId}:${clientAddress(request.headers)}`,
          RATE_LIMIT,
          RATE_WINDOW_SECONDS
        ),
      { workspaceId: resolved.workspaceId }
    )

    if (!allowed) {
      return NextResponse.json({ ok: false }, { status: 429 })
    }

    await withServiceTransaction(
      (client) =>
        recordIncompleteOrderFromDb(client, {
          workspaceId: resolved.workspaceId,
          storeId: resolved.storeId,
          name: parsed.data.name,
          phone: parsed.data.phone,
          variantId: parsed.data.variantId ?? null,
          quantity: parsed.data.quantity ?? 1,
        }),
      { workspaceId: resolved.workspaceId }
    )

    return NextResponse.json({ ok: true }, { status: 202 })
  } catch (error) {
    console.error(
      "[offers] could not capture incomplete order:",
      error instanceof Error ? error.message : String(error)
    )
    return NextResponse.json({ ok: false }, { status: 503 })
  }
}
