"use server"

import { revalidatePath } from "next/cache"

import { databaseError, type DatabaseErrorInfo } from "@/lib/db/errors"
import { withControlPlaneTransaction } from "@/lib/db/tenant"
import { paymentCurrencyError } from "@/lib/payments/currency"
import {
  defaultPaymentProvider,
  getPaymentProvider,
  TEST_GATEWAY_KEY,
} from "@/lib/payments/registry"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

import {
  changeWorkspacePlanFromDb,
  createPlatformPaymentAttemptFromDb,
  markPlatformPaymentAttemptPendingFromDb,
} from "./repository"

/**
 * Changing a plan, and paying for it.
 *
 * Deliberately a server action rather than a route: the authorization is
 * `requireWorkspaceBySlug(slug, "billing.manage")`, and the database re-checks
 * membership inside every function it calls, so neither the page nor the browser
 * decides who may move a workspace onto a plan.
 *
 * Nothing here invents a price. The amount comes from the invoice, which was
 * priced by the database from `plan_prices`.
 */

export type BillingResult<T = null> =
  | { ok: true; data: T }
  | { ok: false; error: string }

export type PlanChangeOutcome = {
  outcome: "APPLIED" | "SCHEDULED" | "UNCHANGED"
  status: string
  effectiveAt: string | null
  amountMinor: number | null
}

/**
 * Error codes worth translating.
 *
 * The database writes the merchant-facing words for these, so they are passed
 * through rather than replaced with something vaguer.
 */
const MERCHANT_ERRORS: Record<string, string> = {
  "22023": "merchant",
  "42501": "not-allowed",
}

function messageFor(error: DatabaseErrorInfo): string {
  if (error.code && MERCHANT_ERRORS[error.code] === "merchant") {
    return error.message
  }

  return "Something went wrong. Try again in a moment."
}

function siteOrigin(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "")
}

/**
 * Which callback a provider should use for a platform payment.
 *
 * Store checkout and platform billing share the adapters but not the routes
 * (requirement 16.2), so the context picks the path. The test gateway is this app
 * and settles through a public confirm route; a real provider posts to its
 * webhook.
 */
function callbackPathFor(providerKey: string): string {
  return providerKey === TEST_GATEWAY_KEY
    ? "/api/v1/public/platform-payments/test/confirm"
    : `/api/v1/webhooks/platform-payments/${providerKey}`
}

export async function changePlan(input: {
  workspaceSlug: string
  planKey: string
  interval: "MONTHLY" | "YEARLY"
}): Promise<BillingResult<PlanChangeOutcome>> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "billing.manage"
  )

  let row

  try {
    row = await withControlPlaneTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        changeWorkspacePlanFromDb(
          client,
          workspace.id,
          input.planKey,
          input.interval
        )
    )
  } catch (error) {
    const info = databaseError(error)
    console.error("[billing] could not change plan:", info.message)
    return { ok: false, error: messageFor(info) }
  }

  revalidatePath(`/billing/${input.workspaceSlug}`)
  revalidatePath(`/dashboard/${input.workspaceSlug}`)

  return {
    ok: true,
    data: {
      outcome: row?.outcome ?? "UNCHANGED",
      status: row?.status ?? "ACTIVE",
      effectiveAt: row?.effectiveAt ?? null,
      amountMinor: row?.amountMinor ?? null,
    },
  }
}

/**
 * Sends the merchant to a gateway to pay an open invoice.
 *
 * Returns the address rather than redirecting, so the client can navigate — the
 * gateway is on another origin, and a server-side redirect from a server action
 * would be a form submission the browser could resubmit.
 */
export async function payOpenInvoice(input: {
  workspaceSlug: string
  invoiceId: string
}): Promise<BillingResult<{ redirectUrl: string }>> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "billing.manage"
  )

  const provider = defaultPaymentProvider()

  if (!provider) {
    // Not a fault the merchant can fix, and not one worth a stack trace: it is a
    // deployment that has no gateway credentials, and the offline path still
    // works.
    return {
      ok: false,
      error:
        "Online payment is not available right now. Contact support and we will take the payment another way.",
    }
  }

  const origin = siteOrigin()

  if (!origin) {
    return { ok: false, error: "This deployment has no site URL configured." }
  }

  const returnUrl = `${origin}/billing/${input.workspaceSlug}?payment=return`
  const cancelUrl = `${origin}/billing/${input.workspaceSlug}?payment=cancelled`

  let attempt

  try {
    attempt = await withControlPlaneTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        createPlatformPaymentAttemptFromDb(client, {
          invoiceId: input.invoiceId,
          providerKey: provider.key,
          idempotencyKey: `billing:${input.invoiceId}:${crypto.randomUUID()}`,
          returnUrl,
          cancelUrl,
        })
    )
  } catch (error) {
    const info = databaseError(error)
    console.error("[billing] could not open a payment attempt:", info.message)
    return { ok: false, error: messageFor(info) }
  }

  const currencyError = paymentCurrencyError(attempt.currency, "billing")

  if (currencyError) {
    return { ok: false, error: currencyError }
  }

  const { data: session, error: sessionError } = await safeSession(
    provider.key,
    {
      attemptId: attempt.id,
      amountMinor: attempt.amount_minor,
      currency: attempt.currency,
      description: `${workspace.name} subscription`,
      returnUrl,
      cancelUrl,
      idempotencyKey: attempt.idempotency_key,
      callbackPath: callbackPathFor(provider.key),
    }
  )

  if (sessionError || !session) {
    console.error("[billing] the provider refused the payment:", sessionError)
    return {
      ok: false,
      error: "The payment could not be started. Try again in a moment.",
    }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        markPlatformPaymentAttemptPendingFromDb(
          client,
          attempt.id,
          session.providerReference,
          {}
        )
    )
  } catch (error) {
    // The attempt exists and the provider has it. Recorded loudly, because an
    // untracked reference is a payment we cannot reconcile from a callback.
    console.error(
      "[billing] could not record the provider reference:",
      databaseError(error).message
    )
  }

  return { ok: true, data: { redirectUrl: session.redirectUrl } }
}

/**
 * Opens a provider session, with the provider looked up rather than trusted.
 *
 * Split out so a throwing adapter — a gateway with no credentials, a bad
 * response — becomes a returned error rather than an exception that surfaces as
 * a 500 on a page a merchant can do nothing about.
 */
async function safeSession(
  providerKey: string,
  intent: Parameters<
    NonNullable<ReturnType<typeof getPaymentProvider>>["createSession"]
  >[0]
) {
  const provider = getPaymentProvider(providerKey)

  if (!provider) {
    return { data: null, error: "The payment provider is not available" }
  }

  try {
    return { data: await provider.createSession(intent), error: null }
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
