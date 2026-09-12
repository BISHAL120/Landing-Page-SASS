import { NextResponse } from "next/server"

import { publicProviders } from "@/lib/payments/registry"

/**
 * The payment methods this deployment can offer.
 *
 * Public and cacheable: it is a list of names, with no credentials and nothing
 * merchant-specific. The checkout reads it to decide whether a shopper needs to
 * choose at all - one provider means no choice worth showing.
 *
 * The provider keys it returns are not a capability. The order route checks the
 * key a shopper submits against the same registry before opening a payment, so
 * naming a provider here buys nothing that sending the key directly would not.
 */
export async function GET() {
  return NextResponse.json(
    { providers: publicProviders() },
    {
      headers: {
        // Short: a deployment that adds a provider should start offering it
        // without a stale cache standing in the way.
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    }
  )
}
