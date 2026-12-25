import { NextResponse, type NextRequest } from "next/server"

import {
  processOrderPaymentResult,
  type OrderPaymentProcessing,
} from "@/lib/commerce/payments"
import { withServiceTransaction } from "@/lib/db/tenant"
import { getPaymentProvider, TEST_GATEWAY_KEY } from "@/lib/payments/registry"

/**
 * The test gateway's callback.
 *
 * This is the stand-in for a provider's webhook. It exists so the outcome of a
 * payment travels the same road a real one will: a server-side call that is
 * verified, normalized into a `PaymentResult`, and applied through
 * `apply_payment_result`, which is the only function that can mark an order paid.
 * The storefront is never told that an order was paid, and nothing in the
 * browser decides it.
 *
 * A real provider gets its own route under `/api/v1/webhooks/payments/[provider]`
 * which verifies a signature against the raw body before calling the same
 * function. This one has no signature to check: its "provider" is a page in this
 * app, and a secret handed to a browser is not a secret.
 *
 * Three guards keep it from being a way to pay for real:
 *
 *   1. `getPaymentProvider` returns nothing in production, so this route is a 404
 *      there.
 *   2. The attempt named by the reference must itself name the test gateway, so
 *      an attempt belonging to a real provider can never be confirmed here.
 *   3. `apply_payment_result` still compares the amount against the attempt.
 */

function failure(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status })
}

export async function POST(request: NextRequest) {
  const provider = getPaymentProvider(TEST_GATEWAY_KEY)

  if (!provider || !provider.isTest) {
    return failure("NOT_FOUND", "Not found.", 404)
  }

  const rawBody = await request.text()

  let result

  try {
    result = await provider.verifyWebhook({ rawBody, headers: request.headers })
  } catch (error) {
    return failure(
      "INVALID_CALLBACK",
      error instanceof Error ? error.message : "Invalid callback.",
      400
    )
  }

  let processed: OrderPaymentProcessing

  try {
    processed = await withServiceTransaction((client) =>
      processOrderPaymentResult(client, {
        providerKey: provider.key,
        result,
        // Taken from our own attempt row, not from the callback body. The test
        // gateway is this app, so there is no independent figure for it to
        // report; a real provider reports its own and the comparison inside
        // apply_payment_result is what catches a mismatch.
        reportedFromAttempt: true,
      })
    )
  } catch {
    return failure("APPLY_FAILED", "Could not record the payment.", 500)
  }

  if (processed.kind === "unknown_reference") {
    return failure("UNKNOWN_PAYMENT", "Unknown payment reference.", 404)
  }

  const { attempt, outcome } = processed

  // The destination comes from our own attempt row rather than from the caller,
  // so nothing about where a shopper is sent is client-supplied.
  return NextResponse.json({
    orderStatus: outcome.order_status ?? null,
    applied: outcome.applied ?? false,
    rejectionReason: outcome.rejection_reason ?? null,
    returnUrl: attempt.return_url,
  })
}
