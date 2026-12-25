import { NextResponse, type NextRequest } from "next/server"

import {
  CHECKOUT_ATTEMPT_LIMIT,
  CHECKOUT_ATTEMPT_WINDOW_SECONDS,
  checkoutErrorMessage,
  checkoutRateLimitKey,
  checkoutRequestSchema,
} from "@/lib/commerce/checkout"
import {
  consumeCheckoutAttemptFromDb,
  createCheckoutOrderFromDb,
  createCodOrderFromDb,
  createPaymentAttemptFromDb,
  markPaymentAttemptPendingFromDb,
  type CheckoutOrderRecord,
  type CodOrderRecord,
} from "@/lib/commerce/payments"
import { databaseError } from "@/lib/db/errors"
import { withServiceTransaction } from "@/lib/db/tenant"
import { paymentCurrencyError } from "@/lib/payments/currency"
import {
  defaultPaymentProvider,
  getPaymentProvider,
} from "@/lib/payments/registry"
import {
  normalizeHost,
  requestStorefrontOrigin,
} from "@/lib/storefront/host"
import { resolveStorefront } from "@/lib/storefront/resolve"

/**
 * Starts a checkout on a published storefront.
 *
 * Two things about this route are unusual for this codebase, and both are
 * deliberate:
 *
 * - It is reachable without a session. A shopper has no account, so the work is
 *   authorized by the *store*: the host they are on has to resolve to a live,
 *   published storefront, and the price is read from that store's product inside
 *   `create_order`. Nothing the caller sends can influence what they are charged.
 * - It runs as the service actor, because `create_order` and the payment
 *   functions are granted to no other role. That key never reaches the browser;
 *   this handler is the only thing that holds it.
 *
 * The store is identified from the request's Host header rather than from a body
 * parameter, so a caller cannot name someone else's store and cannot shop on a
 * hostname that is not serving that store.
 */

function failure(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status })
}

export async function POST(request: NextRequest) {
  const host = normalizeHost(request.headers.get("host") ?? "")
  const resolved = await resolveStorefront(host)

  // Covers an unknown hostname, a store that has never been published and a
  // suspended workspace - the same cases the page itself turns into a 404.
  if (!resolved) {
    return failure("STORE_NOT_AVAILABLE", "This store is not available.", 404)
  }

  let body: unknown

  try {
    body = await request.json()
  } catch {
    return failure("INVALID_REQUEST", "We could not read that request.", 400)
  }

  const parsed = checkoutRequestSchema.safeParse(body)

  if (!parsed.success) {
    const issue = parsed.error.issues[0]

    return failure(
      "INVALID_REQUEST",
      issue?.message ?? "Please check the details you entered.",
      400
    )
  }

  const input = parsed.data

  // Every order holds a slot against the merchant's monthly limit, so an
  // unbounded endpoint is a way to burn a merchant's allowance from a script.
  let allowed: boolean

  try {
    allowed = await withServiceTransaction(
      (client) =>
        consumeCheckoutAttemptFromDb(
          client,
          checkoutRateLimitKey(resolved.storeId, request.headers),
          CHECKOUT_ATTEMPT_LIMIT,
          CHECKOUT_ATTEMPT_WINDOW_SECONDS
        ),
      { workspaceId: resolved.workspaceId }
    )
  } catch (error) {
    // A limiter that cannot run must not become an open door, so the order is
    // refused rather than allowed through unchecked. Refusing is the safer of
    // the two failures: the shopper can try again, whereas an unbounded endpoint
    // silently spends the merchant's quota.
    //
    // Reported as a server fault, not as a rate limit, and logged. The two look
    // identical to a shopper but not to an operator, and a misconfigured key
    // once made every checkout on a deployment return a rate-limit error that
    // nothing had actually rate limited.
    console.error(
      "[checkout] the rate limiter could not run:",
      databaseError(error).message
    )

    return failure(
      "SERVICE_UNAVAILABLE",
      "We could not start your order. Please try again in a moment.",
      503
    )
  }

  if (!allowed) {
    return failure(
      "RATE_LIMITED",
      "Too many attempts. Please wait a minute and try again.",
      429
    )
  }

  const paymentMethod = input.paymentMethod ?? "online"

  // Cash on delivery creates a pending-confirmation order and needs no payment
  // provider session. Price, delivery charge and advance are recomputed inside
  // create_cod_order from the product and the store's own settings.
  if (paymentMethod === "cod") {
    const deliveryZone = input.deliveryZone
    const deliveryAddress = input.deliveryAddress

    if (!deliveryZone || !deliveryAddress) {
      return failure(
        "INVALID_REQUEST",
        "Please check the details you entered.",
        400
      )
    }

    let codOrder: CodOrderRecord

    try {
      codOrder = await withServiceTransaction(
        (client) =>
          createCodOrderFromDb(client, {
            storeId: resolved.storeId,
            quantity: input.quantity,
            customerData: {
              name: input.customer.name,
              email: input.customer.email,
              phone: input.customer.phone ?? "",
              notes: input.customer.notes ?? "",
              consent: input.consent ?? {},
            },
            variantId: input.variantId ?? null,
            idempotencyKey: input.idempotencyKey,
            deliveryZone,
            deliveryAddress,
            advanceTrxId: input.advanceTrxId ?? null,
            advanceSender: input.advanceSender ?? null,
          }),
        { workspaceId: resolved.workspaceId }
      )
    } catch (error) {
      const orderError = databaseError(error)
      const message = checkoutErrorMessage(orderError.code, orderError.message)
      const status =
        orderError.code === "P0003" ||
        orderError.code === "P0014" ||
        orderError.code === "P0025"
          ? 409
          : 400

      return failure(orderError.code ?? "ORDER_FAILED", message, status)
    }

    return NextResponse.json({
      publicId: codOrder.public_id,
      totalMinor: codOrder.total_minor,
      amountDueMinor: codOrder.amount_due_minor,
      currency: codOrder.currency,
      paymentMethod: "cod",
      redirectUrl: `${requestStorefrontOrigin(request.headers)}/order/${codOrder.public_id}`,
    })
  }

  // The shopper's choice, checked against the registry rather than trusted. A key
  // that is not enabled here cannot have come from the picker, and quietly
  // falling back to the default would send them to a page they did not choose.
  if (input.provider && !getPaymentProvider(input.provider)) {
    return failure(
      "PAYMENT_METHOD_UNAVAILABLE",
      "That payment method is not available.",
      400
    )
  }

  const provider = input.provider
    ? getPaymentProvider(input.provider)
    : defaultPaymentProvider()

  if (!provider) {
    return failure(
      "PAYMENTS_UNAVAILABLE",
      "This store cannot take payments yet.",
      503
    )
  }

  let order: CheckoutOrderRecord

  try {
    order = await withServiceTransaction(
      (client) =>
        createCheckoutOrderFromDb(client, {
          storeId: resolved.storeId,
          quantity: input.quantity,
          customerData: {
            name: input.customer.name,
            email: input.customer.email,
            phone: input.customer.phone ?? "",
            notes: input.customer.notes ?? "",
            consent: input.consent ?? {},
          },
          // The shopper's choice, priced by create_order from the variant row
          // itself. Left unset for a product with no options, which is the only
          // case where the base price is the price.
          variantId: input.variantId ?? null,
          couponCode: input.couponCode?.trim() || null,
          idempotencyKey: input.idempotencyKey,
        }),
      { workspaceId: resolved.workspaceId }
    )
  } catch (error) {
    const orderError = databaseError(error)
    const message = checkoutErrorMessage(orderError.code, orderError.message)

    // The limit and a sold-out product are states of the store, not faults, so
    // they are reported as such rather than as a server error.
    const status =
      orderError.code === "P0003" || orderError.code === "P0014" ? 409 : 400

    return failure(orderError.code ?? "ORDER_FAILED", message, status)
  }

  // Where the shopper lands once the provider is done. Built from the request
  // host, so it comes back to the domain they were shopping on.
  const returnUrl = `${requestStorefrontOrigin(request.headers)}/order/${order.public_id}`

  let attempt: {
    id: string
    status: string
    amount_minor: number
    currency: string
  }

  try {
    attempt = await withServiceTransaction(
      (client) =>
        createPaymentAttemptFromDb(client, {
          orderId: order.id,
          providerKey: provider.key,
          // A second attempt for the same order needs its own key, hence the suffix:
          // retrying a dropped connection must reuse the order (same order key) but
          // must not reuse the attempt.
          idempotencyKey: `${input.idempotencyKey}:${provider.key}`,
          returnUrl,
          cancelUrl: returnUrl,
        }),
      { workspaceId: resolved.workspaceId }
    )
  } catch (error) {
    const attemptError = databaseError(error)

    return failure(
      attemptError.code ?? "PAYMENT_FAILED",
      checkoutErrorMessage(attemptError.code),
      400
    )
  }

  const currencyError = paymentCurrencyError(attempt.currency, "checkout")

  if (currencyError) {
    return failure("CURRENCY_NOT_SUPPORTED", currencyError, 400)
  }

  // A resubmitted form whose attempt is already under way or settled needs no
  // second payment. Sending the shopper to the order page is the honest answer:
  // the order exists, and a new provider session would either double-charge or
  // fail on the reference this attempt already holds.
  if (attempt.status !== "CREATED") {
    return NextResponse.json({
      publicId: order.public_id,
      totalMinor: order.total_minor,
      currency: order.currency,
      redirectUrl: returnUrl,
    })
  }

  let session

  try {
    session = await provider.createSession({
      attemptId: attempt.id,
      amountMinor: attempt.amount_minor,
      currency: attempt.currency,
      description: `${resolved.data.storeName} order`,
      returnUrl,
      cancelUrl: returnUrl,
      idempotencyKey: `${input.idempotencyKey}:${provider.key}`,
    })
  } catch {
    // The order is left awaiting payment rather than cancelled: the shopper did
    // nothing wrong, and a retry with the same idempotency key resumes this same
    // order and opens a fresh attempt against it.
    return failure(
      "PAYMENT_FAILED",
      "We could not reach the payment provider. Please try again.",
      502
    )
  }

  try {
    await withServiceTransaction(
      (client) =>
        markPaymentAttemptPendingFromDb(
          client,
          attempt.id,
          session.providerReference,
          { provider: provider.key, test: provider.isTest }
        ),
      { workspaceId: resolved.workspaceId }
    )
  } catch {
    return failure(
      "PAYMENT_FAILED",
      "We could not start the payment. Please try again.",
      502
    )
  }

  return NextResponse.json({
    publicId: order.public_id,
    totalMinor: order.total_minor,
    currency: order.currency,
    redirectUrl: session.redirectUrl,
  })
}
