import { NextResponse, type NextRequest } from "next/server"

import {
  processPlatformPaymentResult,
  type PlatformPaymentProcessing,
} from "@/lib/billing/repository"
import { databaseError } from "@/lib/db/errors"
import { withServiceTransaction } from "@/lib/db/tenant"
import { getPaymentProvider } from "@/lib/payments/registry"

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

  let processed: PlatformPaymentProcessing

  try {
    processed = await withServiceTransaction((client) =>
      processPlatformPaymentResult(client, {
        providerKey: provider.key,
        result,
      })
    )
  } catch (error) {
    console.error(
      `[billing] could not apply ${provider.key} result:`,
      databaseError(error).message
    )

    return new NextResponse("Could not record the payment", { status: 500 })
  }

  if (processed.kind === "unknown_reference") {
    // Logged, because a callback for a reference we do not hold is either a
    // misconfigured callback URL or somebody probing, and both are worth seeing.
    console.error(
      `[billing] ${provider.key} callback for an unknown reference:`,
      result.providerReference
    )

    return new NextResponse("Unknown payment reference", { status: 404 })
  }

  const { attempt, outcome } = processed

  if (outcome.rejection_reason) {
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
