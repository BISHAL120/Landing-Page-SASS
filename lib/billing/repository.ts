import {
  queryOne,
  rpc,
  rpcOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import { toIsoString, toIsoStringOrNull } from "@/lib/db/values"
import type { PaymentResult } from "@/lib/payments/types"

export type PlanChangeRow = {
  outcome: "APPLIED" | "SCHEDULED" | "UNCHANGED"
  status: string
  effectiveAt: string | null
  amountMinor: number | null
}

type RawPlanChangeRow = {
  outcome: PlanChangeRow["outcome"] | null
  status: string | null
  invoice_id: string | null
  amount_minor: number | null
  effective_at: unknown
}

export async function changeWorkspacePlanFromDb(
  client: QueryClient,
  workspaceId: string,
  planKey: string,
  interval: "MONTHLY" | "YEARLY"
): Promise<PlanChangeRow | null> {
  const row = await rpcOne<RawPlanChangeRow>(
    client,
    "change_workspace_plan",
    [workspaceId, planKey, interval]
  )

  if (!row) {
    return null
  }

  return {
    outcome: row.outcome ?? "UNCHANGED",
    status: row.status ?? "ACTIVE",
    effectiveAt: toIsoStringOrNull(row.effective_at),
    amountMinor: row.amount_minor ?? null,
  }
}

export type CreatedPlatformPaymentAttempt = {
  id: string
  amount_minor: number
  currency: string
  idempotency_key: string
}

export async function createPlatformPaymentAttemptFromDb(
  client: QueryClient,
  input: {
    invoiceId: string
    providerKey: string
    idempotencyKey: string
    returnUrl: string
    cancelUrl: string
  }
): Promise<CreatedPlatformPaymentAttempt> {
  const row = await rpcOne<CreatedPlatformPaymentAttempt>(
    client,
    "create_platform_payment_attempt",
    [
      input.invoiceId,
      input.providerKey,
      input.idempotencyKey,
      input.returnUrl,
      input.cancelUrl,
    ]
  )

  if (!row) {
    throw new Error("create_platform_payment_attempt returned no row")
  }

  return row
}

export async function markPlatformPaymentAttemptPendingFromDb(
  client: QueryClient,
  attemptId: string,
  providerReference: string,
  metadata: Record<string, unknown>
): Promise<void> {
  await rpc(client, "mark_platform_payment_attempt_pending", [
    attemptId,
    providerReference,
    metadata,
  ])
}

export type PlatformPaymentAttemptRecord = {
  id: string
  invoice_id: string | null
  workspace_id: string
  provider_key: string
  provider_reference: string | null
  status: string
  amount_minor: number
  currency: string
  return_url: string | null
}

export async function findPlatformPaymentAttemptByReferenceFromDb(
  client: QueryClient,
  providerKey: string,
  providerReference: string
): Promise<PlatformPaymentAttemptRecord | null> {
  return queryOne<PlatformPaymentAttemptRecord>(
    client,
    `select id, invoice_id, workspace_id, provider_key, provider_reference,
            status, amount_minor, currency, return_url
     from public.platform_payment_attempts
     where provider_key = $1 and provider_reference = $2`,
    [providerKey, providerReference]
  )
}

export type ApplyPlatformPaymentOutcome = {
  invoice_id: string | null
  applied: boolean
  rejection_reason: string | null
  subscription_status: string | null
}

export async function applyPlatformPaymentResultFromDb(
  client: QueryClient,
  input: {
    providerKey: string
    result: PaymentResult
    reportedAmountMinor: number | null
    reportedCurrency: string | null
  }
): Promise<ApplyPlatformPaymentOutcome> {
  const row = await rpcOne<ApplyPlatformPaymentOutcome>(
    client,
    "apply_platform_payment_result",
    [
      input.providerKey,
      input.result.providerEventId,
      input.result.providerReference,
      input.result.outcome,
      input.reportedAmountMinor,
      input.reportedCurrency,
      input.result.eventType,
      input.result.payload ?? {},
      input.result.providerTransactionId,
    ]
  )

  if (!row) {
    throw new Error("apply_platform_payment_result returned no row")
  }

  return row
}

export type PlatformPaymentProcessing =
  | { kind: "unknown_reference" }
  | {
      kind: "processed"
      attempt: PlatformPaymentAttemptRecord
      outcome: ApplyPlatformPaymentOutcome
    }

export async function processPlatformPaymentResult(
  client: QueryClient,
  input: { providerKey: string; result: PaymentResult }
): Promise<PlatformPaymentProcessing> {
  let attempt: PlatformPaymentAttemptRecord | null

  try {
    attempt = await findPlatformPaymentAttemptByReferenceFromDb(
      client,
      input.providerKey,
      input.result.providerReference
    )
  } catch {
    return { kind: "unknown_reference" }
  }

  if (!attempt) {
    return { kind: "unknown_reference" }
  }

  const outcome = await applyPlatformPaymentResultFromDb(client, {
    providerKey: input.providerKey,
    result: input.result,
    reportedAmountMinor:
      input.result.amountMinor ?? attempt.amount_minor,
    reportedCurrency: input.result.currency ?? attempt.currency,
  })

  return { kind: "processed", attempt, outcome }
}

// ---------------------------------------------------------------------------
// Billing page reads
// ---------------------------------------------------------------------------

export type BillingSummary = {
  status: string
  billing_interval: string
  current_period_end: string
  cancels_at: string | null
  plan_name: string | null
  next_invoice_id: string | null
  next_invoice_number: string | null
  next_amount_minor: number | null
  next_currency: string | null
  next_due_at: string | null
}

export type BillingInvoice = {
  id: string
  number: string
  status: string
  currency: string
  total_minor: number
  period_start: string
  period_end: string
  issued_at: string
  due_at: string | null
  paid_at: string | null
}

type RawBillingSummary = Omit<
  BillingSummary,
  "current_period_end" | "cancels_at" | "next_due_at"
> & {
  current_period_end: unknown
  cancels_at: unknown
  next_due_at: unknown
}

export async function getBillingSummaryFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<BillingSummary | null> {
  const row = await rpcOne<RawBillingSummary>(
    client,
    "subscription_billing_summary",
    [workspaceId]
  )

  if (!row) {
    return null
  }

  return {
    ...row,
    current_period_end: toIsoString(row.current_period_end),
    cancels_at: toIsoStringOrNull(row.cancels_at),
    next_due_at: toIsoStringOrNull(row.next_due_at),
  }
}

type RawBillingInvoice = Omit<
  BillingInvoice,
  "period_start" | "period_end" | "issued_at" | "due_at" | "paid_at"
> & {
  period_start: unknown
  period_end: unknown
  issued_at: unknown
  due_at: unknown
  paid_at: unknown
}

export async function listWorkspaceInvoicesFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<BillingInvoice[]> {
  const rows = await rpc<RawBillingInvoice>(client, "workspace_invoices", [
    workspaceId,
  ])

  return rows.map((row) => ({
    ...row,
    period_start: toIsoString(row.period_start),
    period_end: toIsoString(row.period_end),
    issued_at: toIsoString(row.issued_at),
    due_at: toIsoStringOrNull(row.due_at),
    paid_at: toIsoStringOrNull(row.paid_at),
  }))
}

export async function getSubscriptionPlanStateFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<{ currentPlanKey: string | null; scheduledAt: string | null }> {
  const row = await queryOne<{
    plan_key: string | null
    scheduled_change_at: unknown
  }>(
    client,
    `select p.key as plan_key, s.scheduled_change_at
     from public.subscriptions s
     left join public.plan_versions pv on pv.id = s.plan_version_id
     left join public.plans p on p.id = pv.plan_id
     where s.workspace_id = $1`,
    [workspaceId]
  )

  return {
    currentPlanKey: row?.plan_key ?? null,
    scheduledAt: toIsoStringOrNull(row?.scheduled_change_at),
  }
}

export async function getSubscriptionAccessBlockedFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<boolean> {
  const value = await rpcScalar<boolean>(
    client,
    "subscription_access_blocked",
    [workspaceId]
  )
  return value === true
}
