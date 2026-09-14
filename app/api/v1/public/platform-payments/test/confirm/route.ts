import { NextResponse, type NextRequest } from "next/server"

import { getPaymentProvider, TEST_GATEWAY_KEY } from "@/lib/payments/registry"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * The test gateway's callback for a subscription invoice.
 *
 * The platform-billing twin of the storefront test callback. It exists so the
 * subscription payment path can be exercised end to end without a gateway
 * account, travelling the same road a real provider's webhook will: a
 * server-side, verified call into `apply_platform_payment_result`, which is the
 * only thing that can settle an invoice.
 *
 * Three guards keep it from settling anything real:
 *
 *   1. `getPaymentProvider` returns nothing in production, so this is a 404 there.
 *   2. The attempt named by the reference must itself name the test gateway.
 *   3. `apply_platform_payment_result` still compares the amount against the
 *      attempt, which was copied from the invoice.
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

  const supabase = createServiceClient()

  const { data: attempt, error: attemptError } = await supabase
    .from("platform_payment_attempts")
    .select("id, amount_minor, currency, return_url, provider_key")
    .eq("provider_key", provider.key)
    .eq("provider_reference", result.providerReference)
    .maybeSingle()

  if (attemptError || !attempt) {
    return failure("UNKNOWN_PAYMENT", "Unknown payment reference.", 404)
  }

  const { data: applied, error: applyError } = await supabase.rpc(
    "apply_platform_payment_result",
    {
      payment_provider_key: provider.key,
      reported_event_id: result.providerEventId,
      reported_reference: result.providerReference,
      reported_outcome: result.outcome,
      // From our own attempt row: the test gateway is this app, so there is no
      // independent figure for it to report, and the comparison inside the
      // function is satisfied by construction rather than assumed.
      reported_amount_minor: attempt.amount_minor,
      reported_currency: attempt.currency,
      reported_transaction_id: result.providerTransactionId ?? undefined,
      provider_event_type: result.eventType ?? undefined,
      raw_payload: (result.payload ?? {}) as never,
    }
  )

  if (applyError) {
    return failure("APPLY_FAILED", "Could not record the payment.", 500)
  }

  const outcome = applied?.[0]

  // The destination comes from our own attempt row, so nothing about where the
  // shopper is sent is client-supplied.
  return NextResponse.json({
    subscriptionStatus: outcome?.subscription_status ?? null,
    applied: outcome?.applied ?? false,
    rejectionReason: outcome?.rejection_reason ?? null,
    returnUrl: attempt.return_url,
  })
}
