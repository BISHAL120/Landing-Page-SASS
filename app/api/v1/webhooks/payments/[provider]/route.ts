import { NextResponse, type NextRequest } from "next/server"

import { dispatchOutboxInBackground } from "@/lib/events/queue"
import { getPaymentProvider } from "@/lib/payments/registry"
import { createServiceClient } from "@/lib/supabase/service"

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

  const supabase = createServiceClient()

  const { data: attempt, error: attemptError } = await supabase
    .from("payment_attempts")
    .select("id, amount_minor, currency, return_url")
    .eq("provider_key", provider.key)
    .eq("provider_reference", result.providerReference)
    .maybeSingle()

  if (attemptError || !attempt) {
    // A notification for a payment we have no record of. Usually the wrong
    // environment: live credentials pointed at a sandbox account, or the
    // reverse.
    console.error(
      `[payments] ${provider.key} notification for unknown reference ${result.providerReference}`
    )

    return new NextResponse("Unknown payment reference", { status: 404 })
  }

  const { data: applied, error: applyError } = await supabase.rpc(
    "apply_payment_result",
    {
      payment_provider_key: provider.key,
      reported_event_id: result.providerEventId,
      reported_reference: result.providerReference,
      reported_outcome: result.outcome,
      // The provider's own figures, which apply_payment_result compares against
      // this attempt before anything is applied.
      reported_amount_minor: result.amountMinor ?? undefined,
      reported_currency: result.currency ?? undefined,
      // Recorded on the attempt so a refund has something to reverse against.
      // The adapter is the only thing that knows which field its provider puts
      // it in.
      reported_transaction_id: result.providerTransactionId ?? undefined,
      provider_event_type: result.eventType ?? undefined,
      raw_payload: (result.payload ?? {}) as never,
    }
  )

  if (applyError) {
    console.error(
      `[payments] ${provider.key} result could not be applied:`,
      applyError.message
    )

    return new NextResponse("Could not record the payment", { status: 500 })
  }

  const outcome = applied?.[0]

  if (outcome?.rejection_reason) {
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
  if (outcome?.applied) {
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
