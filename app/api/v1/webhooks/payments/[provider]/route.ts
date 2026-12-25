import { NextResponse, type NextRequest } from "next/server"

import {
  processOrderPaymentResult,
  type OrderPaymentProcessing,
} from "@/lib/commerce/payments"
import { databaseError } from "@/lib/db/errors"
import { withServiceTransaction } from "@/lib/db/tenant"
import { dispatchOutboxInBackground } from "@/lib/events/queue"
import { getPaymentProvider } from "@/lib/payments/registry"

/**
 * Payment provider notifications.
 *
 * One route for every provider, addressed by key, because the work after
 * verification is identical no matter who sent it: find the attempt, hand the
 * result to `apply_payment_result`, and send the shopper somewhere sensible.
 * Only the verification differs, and that lives in the adapter.
 *
 * This route is the *only* place a payment result enters the system, and it can
 * do nothing on its own:
 *
 * - the provider has to verify the notification (SSLCommerz's validation API, a
 *   signature for providers that sign), and
 * - `apply_payment_result` still compares the amount against the attempt and
 *   refuses to apply anything twice.
 *
 * The same URL serves two callers, which is why the return URLs carry a marker:
 * a browser following the shopper back should be redirected to their order,
 * while a server-to-server IPN just wants a 200 so it stops retrying.
 */

const RETURN_MARKER = "return"

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> }
) {
  const { provider: providerKey } = await context.params

  const provider = getPaymentProvider(providerKey)

  if (!provider) {
    return new NextResponse("Unknown payment provider", { status: 404 })
  }

  const rawBody = await request.text()

  let result

  try {
    result = await provider.verifyWebhook({
      rawBody,
      headers: request.headers,
    })
  } catch (error) {
    // Logged with the provider's own words. This is the branch a forged
    // notification lands in, so it should be visible rather than silent - and
    // the order is deliberately left exactly as it was.
    console.error(
      `[payments] ${provider.key} notification rejected:`,
      error instanceof Error ? error.message : error
    )

    return new NextResponse("Notification could not be verified", {
      status: 400,
    })
  }

  let processed: OrderPaymentProcessing

  try {
    processed = await withServiceTransaction((client) =>
      processOrderPaymentResult(client, {
        providerKey: provider.key,
        result,
        // The provider's own figures, so apply_payment_result can reject an
        // amount or currency it could not verify.
        reportedFromAttempt: false,
      })
    )
  } catch (error) {
    console.error(
      `[payments] ${provider.key} result could not be applied:`,
      databaseError(error).message
    )

    return new NextResponse("Could not record the payment", { status: 500 })
  }

  if (processed.kind === "unknown_reference") {
    // A notification for a payment we have no record of. Usually the wrong
    // environment: live credentials pointed at a sandbox account, or the
    // reverse.
    console.error(
      `[payments] ${provider.key} notification for unknown reference ${result.providerReference}`
    )

    return new NextResponse("Unknown payment reference", { status: 404 })
  }

  const { attempt, outcome } = processed

  if (outcome.rejection_reason) {
    // A real payment that we refused, most likely because the amount does not
    // match the order. Nothing else will surface this, so it is logged at the
    // level an operator will notice.
    console.error(
      `[payments] ${provider.key} result rejected for ${result.providerReference}: ${outcome.rejection_reason}`
    )
  }

  // The payment is committed, so whatever it queued can go out now rather than
  // at the next sweep. Fire-and-forget on purpose: a slow mail provider must not
  // delay the provider's acknowledgement, and the sweep delivers anything this
  // misses.
  if (outcome.applied) {
    void dispatchOutboxInBackground()
  }

  const isShopperReturn = new URL(request.url).searchParams.get("gateway") === RETURN_MARKER
  if (isShopperReturn && attempt.return_url) {
    // 303 so the browser follows with a GET. The order page reads the order's
    // real state, so there is nothing to pass along - the shopper sees whatever
    // actually happened, including when a payment was rejected.
    return NextResponse.redirect(attempt.return_url, 303)
  }

  // The IPN. A 200 tells the provider the notification was received so it stops
  // retrying; the order has already been updated either way.
  return new NextResponse("OK", { status: 200 })
}
