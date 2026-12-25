import { getCurrentUser } from "@/lib/auth/session"
import { databaseError } from "@/lib/db/errors"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import {
  getBillingSummaryFromDb,
  getSubscriptionAccessBlockedFromDb,
  getSubscriptionPlanStateFromDb,
  listWorkspaceInvoicesFromDb,
  type BillingInvoice,
  type BillingSummary,
} from "./repository"

export type BillingOverview = {
  summary: BillingSummary | null
  invoices: BillingInvoice[]
  currentPlanKey: string | null
  scheduledAt: string | null
  error: string | null
}

async function userContext(workspaceId: string) {
  const user = await getCurrentUser()

  if (!user) {
    return null
  }

  return { userId: user.id, workspaceId, actor: "user" as const }
}

export async function getBillingOverview(
  workspaceId: string
): Promise<BillingOverview> {
  const context = await userContext(workspaceId)

  if (!context) {
    return {
      summary: null,
      invoices: [],
      currentPlanKey: null,
      scheduledAt: null,
      error: "Not authenticated.",
    }
  }

  const [summaryResult, invoicesResult, planResult] = await Promise.all([
    withControlPlaneTransaction(context, (client) =>
      getBillingSummaryFromDb(client, workspaceId)
    )
      .then((data) => ({ data, error: null as string | null }))
      .catch((error: unknown) => ({
        data: null,
        error: databaseError(error).message,
      })),
    withControlPlaneTransaction(context, (client) =>
      listWorkspaceInvoicesFromDb(client, workspaceId)
    )
      .then((data) => ({ data, error: null as string | null }))
      .catch((error: unknown) => ({
        data: null,
        error: databaseError(error).message,
      })),
    withControlPlaneTransaction(context, (client) =>
      getSubscriptionPlanStateFromDb(client, workspaceId)
    ).catch(() => ({ currentPlanKey: null, scheduledAt: null })),
  ])

  return {
    summary: summaryResult.data,
    invoices: invoicesResult.data ?? [],
    currentPlanKey: planResult.currentPlanKey,
    scheduledAt: planResult.scheduledAt,
    error: summaryResult.error ?? invoicesResult.error ?? null,
  }
}

export async function getSubscriptionAccessBlocked(
  workspaceId: string
): Promise<{ data: boolean | null; error: string | null }> {
  const context = await userContext(workspaceId)

  if (!context) {
    return { data: null, error: "Not authenticated." }
  }

  try {
    const data = await withControlPlaneTransaction(context, (client) =>
      getSubscriptionAccessBlockedFromDb(client, workspaceId)
    )
    return { data, error: null }
  } catch (error) {
    return { data: null, error: databaseError(error).message }
  }
}
