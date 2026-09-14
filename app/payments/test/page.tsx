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
 * charged, and the buttons call a callback route, which is the only thing that
 * can settle the payment.
 *
 * It serves two contexts — a store order and a platform subscription invoice —
 * and which one is decided by the `callback` the provider was told to use. That
 * is matched against one known path rather than followed: the value arrives in a
 * URL, and handing an arbitrary path to `fetch` would make this page a way to
 * post to anything on the origin.
 */

/** The only platform callback this page will settle. */
const PLATFORM_CALLBACK = "/api/v1/public/platform-payments/test/confirm"

function Panel({
  eyebrow,
  title,
  blurb,
  amountMinor,
  currency,
  footnote,
  settled,
  children,
}: {
  eyebrow: string
  title: string
  blurb: string
  amountMinor: number
  currency: string
  footnote?: string | null
  settled: boolean
  children: React.ReactNode
}) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10 text-white">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)]">
        <p className="text-xs font-semibold tracking-[0.18em] text-amber-400 uppercase">
          {eyebrow}
        </p>

        <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">
          {title}
        </h1>

        <p className="mt-1.5 text-sm text-white/50">{blurb}</p>

        <div className="mt-6 flex items-baseline justify-between rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
          <span className="text-sm text-white/50">Amount</span>
          <span className="text-lg font-semibold">
            {formatPrice(amountMinor, currency)}
          </span>
        </div>

        {footnote && (
          <p className="mt-3 font-mono text-xs text-white/30">{footnote}</p>
        )}

        <div className="mt-6">
          {settled ? (
            <p className="text-sm text-white/50">
              This payment has already been settled.
            </p>
          ) : (
            children
          )}
        </div>

        <div className="mt-8 text-center text-xs text-white/30">
          <Link href="/" className="transition-colors hover:text-white/60">
            Bikry
          </Link>
        </div>
      </div>
    </div>
  )
}

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ reference?: string; callback?: string }>
}) => {
  const { reference, callback } = await searchParams

  if (!reference) {
    notFound()
  }

  const supabase = createServiceClient()

  // ---------------------------------------------------------------------------
  // A subscription invoice
  // ---------------------------------------------------------------------------
  if (callback === PLATFORM_CALLBACK) {
    const { data: attempt } = await supabase
      .from("platform_payment_attempts")
      .select("id, status, amount_minor, currency")
      .eq("provider_key", TEST_GATEWAY_KEY)
      .eq("provider_reference", reference)
      .maybeSingle()

    if (!attempt) {
      notFound()
    }

    const isSettled = attempt.status !== "CREATED" && attempt.status !== "PENDING"

    return (
      <Panel
        eyebrow="Test gateway"
        title="Complete your payment"
        blurb="No money moves through this page. It settles a subscription invoice the same way a provider's callback will."
        amountMinor={attempt.amount_minor}
        currency={attempt.currency}
        footnote="Subscription invoice"
        settled={isSettled}
      >
        <TestGatewayButtons reference={reference} confirmPath={PLATFORM_CALLBACK} />
      </Panel>
    )
  }

  // ---------------------------------------------------------------------------
  // A store order
  // ---------------------------------------------------------------------------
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
    <Panel
      eyebrow="Test gateway"
      title={store?.name ?? "Complete your payment"}
      blurb="No money moves through this page. It exists so the checkout can be tested end to end before a real provider is connected."
      amountMinor={attempt.amount_minor}
      currency={attempt.currency}
      footnote={order ? `Order ${order.public_id}` : null}
      settled={isSettled}
    >
      <TestGatewayButtons reference={reference} />
    </Panel>
  )
}

export default Page
