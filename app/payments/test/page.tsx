import Link from "next/link"
import { notFound } from "next/navigation"

import { TestGatewayButtons } from "@/components/payments/test-gateway-buttons"
import { formatPrice } from "@/lib/stores/schema"
import { createServiceClient } from "@/lib/supabase/service"
import { TEST_GATEWAY_KEY } from "@/lib/payments/registry"

/**
 * The test gateway's hosted payment page.
 *
 * Stands in for the page a real provider would serve on its own domain. It lives
 * on the platform's hostname rather than the merchant's, because that is what
 * "hosted payment page" means: the shopper leaves the storefront, pays, and is
 * sent back.
 *
 * The page itself decides nothing. It reads the attempt to show what is being
 * charged, and the buttons call the callback route, which is the only thing that
 * can mark the order paid.
 */

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ reference?: string }>
}) => {
  const { reference } = await searchParams

  if (!reference) {
    notFound()
  }

  const supabase = createServiceClient()

  const { data: attempt } = await supabase
    .from("payment_attempts")
    .select(
      "id, status, amount_minor, currency, orders(public_id, status, stores(name))"
    )
    .eq("provider_key", TEST_GATEWAY_KEY)
    .eq("provider_reference", reference)
    .maybeSingle()

  if (!attempt) {
    notFound()
  }

  const order = Array.isArray(attempt.orders)
    ? attempt.orders[0]
    : attempt.orders
  const store = order
    ? Array.isArray(order.stores)
      ? order.stores[0]
      : order.stores
    : null

  const isSettled = attempt.status !== "CREATED" && attempt.status !== "PENDING"

  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10 text-white">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)]">
        <p className="text-xs font-semibold tracking-[0.18em] text-amber-400 uppercase">
          Test gateway
        </p>

        <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">
          {store?.name ?? "Complete your payment"}
        </h1>

        <p className="mt-1.5 text-sm text-white/50">
          No money moves through this page. It exists so the checkout can be
          tested end to end before a real provider is connected.
        </p>

        <div className="mt-6 flex items-baseline justify-between rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
          <span className="text-sm text-white/50">Amount</span>
          <span className="text-lg font-semibold">
            {formatPrice(attempt.amount_minor, attempt.currency)}
          </span>
        </div>

        {order && (
          <p className="mt-3 font-mono text-xs text-white/30">
            Order {order.public_id}
          </p>
        )}

        <div className="mt-6">
          {isSettled ? (
            <p className="text-sm text-white/50">
              This payment has already been settled.
            </p>
          ) : (
            <TestGatewayButtons reference={reference} />
          )}
        </div>

        <div className="mt-8 text-center text-xs text-white/30">
          <Link href="/" className="transition-colors hover:text-white/60">
            LaunchLayer
          </Link>
        </div>
      </div>
    </div>
  )
}

export default Page
