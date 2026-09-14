import { NextResponse, type NextRequest } from "next/server"

import { getPaymentProvider } from "@/lib/payments/registry"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * Where to send a shopper when the attempt has no return URL of its own.
 *
 * `NextResponse.redirect` needs an absolute URL, so an unset site URL is not a
 * fallback - it is a reason to answer the provider with a plain 200 instead.
 */
function billingFallback(): string | null {
  const origin = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "")

  return origin ? `${origin}/billing?payment=return` : null
}

/**
 * The platform-billing payment callback.
 *
 * A sibling of the storefront webhook rather than a branch inside it. The two
 * contexts have separate ledgers, separate credentials and separate reporting
 * (requirement 16.2), and the one thing that must never happen is a subscription
 * payment being applied to an order — or the reverse. Two routes with two apply
 * functions makes that impossible rather than unlikely.
 *
 * A shopper arriving back on the return URL decides nothing: the invoice is only
 * ever settled here, from a call the provider makes server-to-server.
 */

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
    console.error(
      `[billing] ${provider.key} callback rejected:`,
      error instanceof Error ? error.message : error
    )

    return new NextResponse("Callback could not be verified", { status: 400 })
  }

  const supabase = createServiceClient()

  const { data: attempt, error: attemptError } = await supabase
    .from("platform_payment_attempts")
    .select("id, amount_minor, currency, return_url, provider_key")
    .eq("provider_key", provider.key)
    .eq("provider_reference", result.providerReference)
    .maybeSingle()

  if (attemptError || !attempt) {
    // Logged, because a callback for a reference we do not hold is either a
    // misconfigured callback URL or somebody probing, and both are worth seeing.
    console.error(
      `[billing] ${provider.key} callback for an unknown reference:`,
      result.providerReference
    )

    return new NextResponse("Unknown payment reference", { status: 404 })
  }

  const { data: applied, error: applyError } = await supabase.rpc(
    "apply_platform_payment_result",
    {
      payment_provider_key: provider.key,
      reported_event_id: result.providerEventId,
      reported_reference: result.providerReference,
      reported_outcome: result.outcome,
      // The provider's own figures when it reports them. The test gateway is
      // this app and reports none, so it is filled from our own row - the
      // comparison inside the function is what catches a real mismatch.
      reported_amount_minor: result.amountMinor ?? attempt.amount_minor,
      reported_currency: result.currency ?? attempt.currency,
      reported_transaction_id: result.providerTransactionId ?? undefined,
      provider_event_type: result.eventType ?? undefined,
      raw_payload: (result.payload ?? {}) as never,
    }
  )

  if (applyError) {
    console.error(
      `[billing] could not apply ${provider.key} result:`,
      applyError.message
    )

    return new NextResponse("Could not record the payment", { status: 500 })
  }

  const outcome = applied?.[0]

  if (outcome?.rejection_reason) {
    // A payment we refused. Nothing else surfaces it, so it is logged where an
    // operator will find it.
    console.error(
      `[billing] ${provider.key} result refused for ${result.providerReference}: ${outcome.rejection_reason}`
    )
  }

  // A browser following the shopper back is redirected to their billing page; a
  // server-to-server call just wants a 200 so the provider stops retrying.
  const isShopperReturn =
    new URL(request.url).searchParams.get("gateway") === "return"

  if (isShopperReturn) {
    const destination = attempt.return_url ?? billingFallback()

    if (destination) {
      return NextResponse.redirect(destination, 303)
    }
  }

  return new NextResponse("OK", { status: 200 })
}
