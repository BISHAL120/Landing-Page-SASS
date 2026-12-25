/**
 * Platform billing webhook hardening (PGlite + mocked UddoktaPay).
 *
 * UddoktaPay's server-side verify-payment call is stubbed; no request leaves
 * this process. The real `uddoktapay.verifyWebhook` adapter and the real
 * `apply_platform_payment_result` SQL are exercised together so the checks
 * cover amount/reference mismatches, duplicate delivery idempotency and the
 * separation between storefront-order and platform-billing ledgers.
 */
import {
  asQueryClient,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  grantPlatformAdmin,
  planVersion,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"
import { processPlatformPaymentResult } from "../../lib/billing/repository.ts"
import {
  processOrderPaymentResult,
} from "../../lib/commerce/payments.ts"
import {
  uddoktapay,
  UDDOKTAPAY_KEY,
} from "../../lib/payments/uddoktapay.ts"
import type { PaymentResult } from "../../lib/payments/types.ts"

const { check, finish } = createChecker()

const BASE_URL = "https://pay.example.com/"
const API_KEY = "uddoktapay-billing-test-key"
const VERIFY_PATH = "/api/verify-payment"

type FetchCall = {
  url: string
  method: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function stubVerifyFetch(response: Record<string, unknown>): {
  calls: FetchCall[]
  restore: () => void
} {
  const calls: FetchCall[] = []
  const original = globalThis.fetch

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    const headers: Record<string, string> = {}

    for (const [key, value] of new Headers(init?.headers).entries()) {
      headers[key.toLowerCase()] = value
    }

    let body: Record<string, unknown> = {}

    try {
      body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
    } catch {
      body = {}
    }

    calls.push({
      url,
      method: init?.method ?? "GET",
      headers,
      body,
    })

    return jsonResponse(response)
  }) as typeof fetch

  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

function decimalString(amountMinor: number): string {
  const absolute = Math.abs(amountMinor)
  return `${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`
}

function asTime(value: Date | string | null | undefined): number {
  return value === null || value === undefined
    ? Number.NaN
    : new Date(value).getTime()
}

type BillingFixture = {
  ownerId: string
  workspaceId: string
  invoiceId: string
  invoiceAmountMinor: number
  invoiceCurrency: string
  attemptId: string
  reference: string
}

let attemptSequence = 0

async function createBillingFixture(
  db: IsolationDb,
  operatorId: string,
  name: string
): Promise<BillingFixture> {
  const owner = await seedUser(db, {
    email: `platform-billing-${name}@example.com`,
    fullName: `${name} Owner`,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: owner.id,
    name: `Billing ${name}`,
    slug: `billing-webhook-${name}`,
  })
  const versionId = await planVersion(db, "STANDARD")

  await db.service(async (client) => {
    await client.query(
      "update public.subscriptions set plan_version_id = $1 where workspace_id = $2",
      [versionId, workspace.id]
    )
  })

  const invoiceId = await db.user(operatorId, undefined, async (client) => {
    const result = await client.query(
      "select public.admin_issue_invoice($1, $2) as id",
      [workspace.id, "billing webhook hardening test"]
    )
    return (result.rows[0] as { id: string }).id
  })

  const invoice = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, total_minor, currency
       from public.subscription_invoices where id = $1`,
      [invoiceId]
    )
    return result.rows[0] as {
      status: string
      total_minor: number
      currency: string
    }
  })

  attemptSequence += 1
  const reference = `BKPLAT${name.toUpperCase().slice(0, 10)}${attemptSequence}`
  const idempotencyKey = `billing-webhook-${name}-${attemptSequence}`

  const attempt = await db.user(owner.id, workspace.id, async (client) => {
    const result = await client.query(
      `select * from public.create_platform_payment_attempt($1, $2, $3, $4, $5)`,
      [
        invoiceId,
        UDDOKTAPAY_KEY,
        idempotencyKey,
        "https://app.example.com/billing?payment=return",
        "https://app.example.com/billing?payment=cancelled",
      ]
    )
    const row = result.rows[0] as { id: string }

    await client.query(
      "select public.mark_platform_payment_attempt_pending($1, $2, $3::jsonb)",
      [row.id, reference, JSON.stringify({ source: "hardening-test" })]
    )

    return row
  })

  return {
    ownerId: owner.id,
    workspaceId: workspace.id,
    invoiceId,
    invoiceAmountMinor: invoice.total_minor,
    invoiceCurrency: invoice.currency,
    attemptId: attempt.id,
    reference,
  }
}

async function deliverPlatformWebhook(
  db: IsolationDb,
  input: {
    invoiceId: string
    reference: string
    amountMinor: number
    providerInvoiceId?: string
    providerStatus?: string
    transactionId?: string
    rawBody?: Record<string, unknown>
  }
): Promise<{
  verified: PaymentResult
  processed: Awaited<ReturnType<typeof processPlatformPaymentResult>>
  calls: FetchCall[]
}> {
  const verification = {
    status: input.providerStatus ?? "COMPLETED",
    invoice_id: input.providerInvoiceId ?? input.invoiceId,
    amount: decimalString(input.amountMinor),
    metadata: {
      provider_reference: input.reference,
      attempt_id: "platform-attempt",
    },
    payment_method: "bKash",
    transaction_id: input.transactionId ?? `TX-${input.reference}`,
  }
  const stubbed = stubVerifyFetch(verification)

  try {
    const verified = await uddoktapay.verifyWebhook({
      rawBody: JSON.stringify(
        input.rawBody ?? {
          invoice_id: input.invoiceId,
          status: "COMPLETED",
        }
      ),
      headers: new Headers({ "RT-UDDOKTAPAY-API-KEY": API_KEY }),
    })

    const processed = await db.service((client) =>
      processPlatformPaymentResult(asQueryClient(client), {
        providerKey: UDDOKTAPAY_KEY,
        result: verified,
      })
    )

    return { verified, processed, calls: stubbed.calls }
  } finally {
    stubbed.restore()
  }
}

withIsolationDb(async (db) => {
  const previousBase = process.env.UDDOKTAPAY_BASE_URL
  const previousKey = process.env.UDDOKTAPAY_API_KEY
  process.env.UDDOKTAPAY_BASE_URL = BASE_URL
  process.env.UDDOKTAPAY_API_KEY = API_KEY

  try {
    const operator = await seedUser(db, {
      email: "platform-billing-operator@example.com",
      fullName: "Billing Operator",
    })
    await grantPlatformAdmin(db, operator.id, operator.email, "billing webhook test")

    // -----------------------------------------------------------------------
    // Success + trust boundary
    // -----------------------------------------------------------------------
    const success = await createBillingFixture(db, operator.id, "success")
    const first = await deliverPlatformWebhook(db, {
      invoiceId: success.invoiceId,
      reference: success.reference,
      amountMinor: success.invoiceAmountMinor,
      // The callback body claims a different amount/reference; only the
      // server-side verification response may decide.
      rawBody: {
        invoice_id: success.invoiceId,
        status: "COMPLETED",
        amount: "0.01",
        metadata: { provider_reference: "FORGED-BODY-REFERENCE" },
      },
    })

    check(
      "the webhook calls verify-payment server-side with our key and ignores body claims",
      first.calls.length === 1 &&
        first.calls[0]?.url === `${BASE_URL}${VERIFY_PATH.slice(1)}` &&
        first.calls[0]?.method === "POST" &&
        first.calls[0]?.headers["rt-uddoktapay-api-key"] === API_KEY &&
        first.calls[0]?.body.invoice_id === success.invoiceId &&
        first.verified.providerReference === success.reference &&
        first.verified.amountMinor === success.invoiceAmountMinor &&
        first.verified.currency === "BDT" &&
        first.verified.providerEventId === success.invoiceId,
      { calls: first.calls, verified: first.verified }
    )

    const successInvoice = await db.one<{
      status: string
      paid_source: string | null
      paid_reference: string | null
      paid_at: Date | string | null
    }>(
      `select status::text as status, paid_source, paid_reference, paid_at
       from public.subscription_invoices where id = $1`,
      [success.invoiceId]
    )
    const successAttempt = await db.one<{
      status: string
      provider_transaction_id: string | null
    }>(
      `select status::text as status, provider_transaction_id
       from public.platform_payment_attempts where id = $1`,
      [success.attemptId]
    )
    const successEvents = await db.service(async (client) => {
      const result = await client.query(
        `select id, processed_at from public.platform_payment_events
         where provider_key = $1 and provider_event_id = $2`,
        [UDDOKTAPAY_KEY, success.invoiceId]
      )
      return result.rows as {
        id: string
        processed_at: Date | string | null
      }[]
    })
    const successOutbox = await db.scalar<number>(
      `select count(*)::int from public.tenant_outbox_events
       where workspace_id = $1 and topic = 'subscription.paid'`,
      [success.workspaceId]
    )

    check(
      "a matching verified payment settles the invoice and subscription exactly once",
      first.processed.kind === "processed" &&
        first.processed.outcome.applied === true &&
        first.processed.outcome.rejection_reason === null &&
        first.processed.outcome.subscription_status === "ACTIVE" &&
        successInvoice?.status === "PAID" &&
        successInvoice.paid_source === `provider:${UDDOKTAPAY_KEY}` &&
        successInvoice.paid_reference === success.reference &&
        successInvoice.paid_at !== null &&
        successAttempt?.status === "SUCCEEDED" &&
        successAttempt.provider_transaction_id === `TX-${success.reference}` &&
        successEvents.length === 1 &&
        successEvents[0]?.processed_at !== null &&
        successOutbox === 1,
      {
        processed: first.processed,
        successInvoice,
        successAttempt,
        successEvents,
        successOutbox,
      }
    )

    // -----------------------------------------------------------------------
    // Duplicate webhook id idempotency
    // -----------------------------------------------------------------------
    const subscriptionBefore = await db.service(async (client) => {
      const result = await client.query(
        "select current_period_end from public.subscriptions where workspace_id = $1",
        [success.workspaceId]
      )
      return result.rows[0] as { current_period_end: Date | string }
    })
    const paidAtBefore = successInvoice?.paid_at ?? null
    const duplicate = await deliverPlatformWebhook(db, {
      invoiceId: success.invoiceId,
      reference: success.reference,
      amountMinor: success.invoiceAmountMinor,
    })

    const afterDuplicate = await db.service(async (client) => {
      const invoice = await client.query(
        "select status::text as status, paid_at from public.subscription_invoices where id = $1",
        [success.invoiceId]
      )
      const events = await client.query(
        `select count(*)::int as count from public.platform_payment_events
         where provider_key = $1 and provider_event_id = $2`,
        [UDDOKTAPAY_KEY, success.invoiceId]
      )
      const outbox = await client.query(
        `select count(*)::int as count from public.tenant_outbox_events
         where workspace_id = $1 and topic = 'subscription.paid'`,
        [success.workspaceId]
      )
      const subscription = await client.query(
        "select current_period_end from public.subscriptions where workspace_id = $1",
        [success.workspaceId]
      )
      return {
        invoice: invoice.rows[0] as {
          status: string
          paid_at: Date | string | null
        },
        events: Number((events.rows[0] as { count: number }).count),
        outbox: Number((outbox.rows[0] as { count: number }).count),
        periodEnd: (subscription.rows[0] as { current_period_end: Date | string })
          .current_period_end,
      }
    })

    check(
      "a duplicate webhook delivery is ignored and does not settle or queue again",
      duplicate.processed.kind === "processed" &&
        duplicate.processed.outcome.applied === false &&
        duplicate.processed.outcome.rejection_reason ===
          "This event was already applied" &&
        afterDuplicate.invoice.status === "PAID" &&
        asTime(afterDuplicate.invoice.paid_at) === asTime(paidAtBefore) &&
        afterDuplicate.events === 1 &&
        afterDuplicate.outbox === 1 &&
        asTime(afterDuplicate.periodEnd) ===
          asTime(subscriptionBefore.current_period_end),
      { duplicate: duplicate.processed, afterDuplicate }
    )

    // -----------------------------------------------------------------------
    // Amount mismatch
    // -----------------------------------------------------------------------
    const mismatch = await createBillingFixture(db, operator.id, "mismatch")
    const mismatchResult = await deliverPlatformWebhook(db, {
      invoiceId: mismatch.invoiceId,
      reference: mismatch.reference,
      amountMinor: mismatch.invoiceAmountMinor - 1,
    })
    const mismatchInvoice = await db.one<{
      status: string
      paid_at: Date | string | null
    }>(
      `select status::text as status, paid_at
       from public.subscription_invoices where id = $1`,
      [mismatch.invoiceId]
    )
    const mismatchAttempt = await db.one<{
      status: string
      provider_metadata: { rejection?: string } | null
    }>(
      `select status::text as status, provider_metadata
       from public.platform_payment_attempts where id = $1`,
      [mismatch.attemptId]
    )
    const mismatchOutbox = await db.scalar<number>(
      `select count(*)::int from public.tenant_outbox_events
       where workspace_id = $1 and topic = 'subscription.paid'`,
      [mismatch.workspaceId]
    )

    check(
      "a verified payment with the wrong amount is rejected and leaves the invoice open",
      mismatchResult.processed.kind === "processed" &&
        mismatchResult.processed.outcome.applied === false &&
        mismatchResult.processed.outcome.rejection_reason ===
          "The reported amount does not match the invoice" &&
        mismatchInvoice?.status === "OPEN" &&
        mismatchInvoice.paid_at === null &&
        mismatchAttempt?.status === "FAILED" &&
        mismatchAttempt.provider_metadata?.rejection ===
          "The reported amount does not match the invoice" &&
        mismatchOutbox === 0,
      {
        processed: mismatchResult.processed,
        mismatchInvoice,
        mismatchAttempt,
        mismatchOutbox,
      }
    )

    // -----------------------------------------------------------------------
    // Reference mismatch: unknown reference
    // -----------------------------------------------------------------------
    const unknown = await createBillingFixture(db, operator.id, "unknown")
    const unknownResult = await deliverPlatformWebhook(db, {
      invoiceId: unknown.invoiceId,
      reference: `BK-UNKNOWN-${unknown.attemptId.slice(0, 8)}`,
      amountMinor: unknown.invoiceAmountMinor,
    })
    const unknownInvoice = await db.one<{
      status: string
      paid_at: Date | string | null
    }>(
      `select status::text as status, paid_at
       from public.subscription_invoices where id = $1`,
      [unknown.invoiceId]
    )
    const unknownAttempt = await db.scalar<string>(
      "select status::text from public.platform_payment_attempts where id = $1",
      [unknown.attemptId]
    )
    const unknownEvents = await db.service(async (client) => {
      const result = await client.query(
        `select count(*)::int as count from public.platform_payment_events
         where provider_key = $1 and provider_event_id = $2`,
        [UDDOKTAPAY_KEY, unknown.invoiceId]
      )
      return Number((result.rows[0] as { count: number }).count)
    })

    check(
      "a verified payment for an unknown reference settles nothing and records no event",
      unknownResult.processed.kind === "unknown_reference" &&
        unknownInvoice?.status === "OPEN" &&
        unknownInvoice.paid_at === null &&
        unknownAttempt === "PENDING" &&
        unknownEvents === 0,
      { processed: unknownResult.processed, unknownInvoice, unknownAttempt, unknownEvents }
    )

    // -----------------------------------------------------------------------
    // Reference mismatch: verification naming a different invoice
    // -----------------------------------------------------------------------
    const wrongInvoice = await createBillingFixture(db, operator.id, "wronginvoice")
    const stubbedWrongInvoice = stubVerifyFetch({
      status: "COMPLETED",
      invoice_id: "provider-someone-elses-invoice",
      amount: decimalString(wrongInvoice.invoiceAmountMinor),
      metadata: {
        provider_reference: wrongInvoice.reference,
        attempt_id: "platform-attempt",
      },
    })
    let wrongInvoiceError = ""
    try {
      await uddoktapay.verifyWebhook({
        rawBody: JSON.stringify({ invoice_id: wrongInvoice.invoiceId }),
        headers: new Headers({ "RT-UDDOKTAPAY-API-KEY": API_KEY }),
      })
    } catch (error) {
      wrongInvoiceError = error instanceof Error ? error.message : String(error)
    } finally {
      stubbedWrongInvoice.restore()
    }
    const wrongInvoiceRow = await db.one<{ status: string }>(
      "select status::text as status from public.subscription_invoices where id = $1",
      [wrongInvoice.invoiceId]
    )
    check(
      "a verification response naming a different invoice is refused before applying",
      wrongInvoiceError.includes("different invoice") &&
        stubbedWrongInvoice.calls.length === 1 &&
        wrongInvoiceRow?.status === "OPEN",
      { wrongInvoiceError, calls: stubbedWrongInvoice.calls.length, wrongInvoiceRow }
    )

    // -----------------------------------------------------------------------
    // Storefront order reference cannot settle a platform payment
    // -----------------------------------------------------------------------
    const orderOwner = await seedUser(db, {
      email: "platform-billing-order-owner@example.com",
      fullName: "Order Owner",
    })
    const orderWorkspace = await createWorkspaceFor(db, {
      userId: orderOwner.id,
      name: "Cross Context Order",
      slug: "cross-context-order",
    })
    const orderStore = await createStoreFor(db, {
      userId: orderOwner.id,
      workspaceId: orderWorkspace.id,
      name: "Cross Context Store",
      subdomain: "cross-context-store",
      currency: "BDT",
    })
    await db.service(async (client) => {
      await client.query(
        "update public.stores set status = 'PUBLISHED' where id = $1",
        [orderStore.id]
      )
      await client.query(
        `insert into public.products
           (workspace_id, store_id, title, price_minor, currency, availability)
         values ($1, $2, 'Cross Context Product', 4500, 'BDT', 'AVAILABLE')`,
        [orderWorkspace.id, orderStore.id]
      )
    })

    const orderFixture = await db.service(async (client) => {
      const orderResult = await client.query(
        "select * from public.create_order($1, 1, $2::jsonb, null, $3)",
        [
          orderStore.id,
          JSON.stringify({
            email: "cross-context-shopper@example.com",
            name: "Shopper",
            phone: "+8801712345678",
            consent: { marketing: false },
          }),
          "cross-context-order-key",
        ]
      )
      const order = orderResult.rows[0] as {
        id: string
        total_minor: number
        currency: string
      }
      const attemptResult = await client.query(
        "select * from public.create_payment_attempt($1, $2, $3, null, null, null)",
        [order.id, UDDOKTAPAY_KEY, "cross-context-attempt-key"]
      )
      const attempt = attemptResult.rows[0] as { id: string }
      const orderReference = "ORDER-CROSS-CONTEXT-REF"
      await client.query(
        "select * from public.mark_payment_attempt_pending($1, $2, '{}'::jsonb)",
        [attempt.id, orderReference]
      )
      return { order, attempt, orderReference }
    })

    const crossOrderResult = await deliverPlatformWebhook(db, {
      invoiceId: "invoice-cross-context",
      reference: orderFixture.orderReference,
      amountMinor: orderFixture.order.total_minor,
    })
    const orderAfterCross = await db.one<{ status: string; paid_at: Date | string | null }>(
      "select status::text as status, paid_at from public.orders where id = $1",
      [orderFixture.order.id]
    )
    const orderAttemptAfterCross = await db.scalar<string>(
      "select status::text from public.payment_attempts where id = $1",
      [orderFixture.attempt.id]
    )
    check(
      "a storefront order reference cannot satisfy a platform billing webhook",
      crossOrderResult.processed.kind === "unknown_reference" &&
        orderAfterCross?.status === "PENDING_PAYMENT" &&
        orderAfterCross.paid_at === null &&
        orderAttemptAfterCross === "PENDING",
      {
        processed: crossOrderResult.processed,
        orderAfterCross,
        orderAttemptAfterCross,
      }
    )

    // -----------------------------------------------------------------------
    // Platform reference cannot settle a storefront order
    // -----------------------------------------------------------------------
    const reverseInvoice = await createBillingFixture(db, operator.id, "reverse")
    const reverseAttemptBefore = await db.scalar<string>(
      "select status::text from public.platform_payment_attempts where id = $1",
      [reverseInvoice.attemptId]
    )
    const reverseResult = await db.service((client) =>
      processOrderPaymentResult(asQueryClient(client), {
        providerKey: UDDOKTAPAY_KEY,
        reportedFromAttempt: false,
        result: {
          providerEventId: reverseInvoice.invoiceId,
          providerReference: reverseInvoice.reference,
          outcome: "SUCCEEDED",
          providerTransactionId: `TX-${reverseInvoice.reference}`,
          amountMinor: reverseInvoice.invoiceAmountMinor,
          currency: reverseInvoice.invoiceCurrency,
          eventType: "COMPLETED",
          payload: {},
        },
      })
    )
    const reverseInvoiceAfter = await db.one<{
      status: string
      paid_at: Date | string | null
    }>(
      `select status::text as status, paid_at
       from public.subscription_invoices where id = $1`,
      [reverseInvoice.invoiceId]
    )
    const reverseAttemptAfter = await db.scalar<string>(
      "select status::text from public.platform_payment_attempts where id = $1",
      [reverseInvoice.attemptId]
    )
    check(
      "a platform billing reference cannot be applied through the storefront order ledger",
      reverseResult.kind === "unknown_reference" &&
        reverseInvoiceAfter?.status === "OPEN" &&
        reverseInvoiceAfter.paid_at === null &&
        reverseAttemptBefore === "PENDING" &&
        reverseAttemptAfter === "PENDING",
      { reverseResult, reverseInvoiceAfter, reverseAttemptBefore, reverseAttemptAfter }
    )

    finish("billing-webhooks")
  } finally {
    if (previousBase === undefined) delete process.env.UDDOKTAPAY_BASE_URL
    else process.env.UDDOKTAPAY_BASE_URL = previousBase
    if (previousKey === undefined) delete process.env.UDDOKTAPAY_API_KEY
    else process.env.UDDOKTAPAY_API_KEY = previousKey
  }
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
