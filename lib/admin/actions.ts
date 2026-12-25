"use server"

import { revalidatePath, revalidateTag } from "next/cache"

import { requirePlatformAdmin } from "@/lib/admin/guard"
import { databaseError } from "@/lib/db/errors"
import { withControlPlaneTransaction } from "@/lib/db/tenant"
import { isBdtCurrency } from "@/lib/locale/bd"
import { registryCatalogPayload } from "@/lib/marketplace/catalog"
import { STOREFRONT_CACHE_TAG } from "@/lib/storefront/resolve"

import {
  PLAN_BDT_ONLY_ERROR,
  cancelSubscriptionFromDb,
  cancelTenantOperationFromDb,
  grantFeatureFromDb,
  grantMarketplaceVariantFromDb,
  issueInvoiceFromDb,
  reactivateProfileFromDb,
  reactivateStoreFromDb,
  reactivateSubscriptionFromDb,
  reactivateWorkspaceFromDb,
  recordManualPaymentFromDb,
  recordMarketplacePurchaseFromDb,
  requestTenantOperationFromDb,
  retryOutboxEventFromDb,
  retryProvisioningJobFromDb,
  retryTenantOperationFromDb,
  revokeFeatureFromDb,
  revokeMarketplaceVariantFromDb,
  saveFeatureFromDb,
  saveMarketplaceVariantFromDb,
  savePlanFromDb,
  searchWorkspacesFromDb,
  suspendProfileFromDb,
  suspendStoreFromDb,
  suspendWorkspaceFromDb,
  syncMarketplaceCatalogFromDb,
  type AdminWorkspaceOption,
} from "./repository"

export type { AdminWorkspaceOption } from "./repository"

/**
 * Admin writes.
 *
 * Every action is a server action behind `requirePlatformAdmin`, and the
 * database call runs in a transaction carrying the operator's `app.user_id`
 * claim. The SECURITY DEFINER functions re-check `is_platform_admin()`, write
 * the audit row, and refuse a non-operator independently of the panel guard.
 *
 * Profile suspension additionally syncs `auth_users.status` (0003) in the same
 * transaction, because the own-auth session layer reads that control-plane row.
 */

export type AdminResult = { ok: true } | { ok: false; error: string }

export type PlanPriceInput = {
  currency: string
  interval: string
  amountMinor: number
}

/**
 * Feature key to value. `null` is unlimited and an omitted key revokes it; a
 * string carries an ENUM feature's named value.
 */
export type PlanEntitlementsInput = Record<
  string,
  number | boolean | string | null
>

export async function savePlan(input: {
  planId: string
  name: string
  description: string
  sortOrder: number
  prices: PlanPriceInput[]
  entitlements: PlanEntitlementsInput
  applyToSubscribers: boolean
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.name.trim().length === 0) {
    return { ok: false, error: "A plan needs a name." }
  }

  if (input.prices.length === 0) {
    return { ok: false, error: "A plan needs at least one price." }
  }

  if (input.prices.some((price) => price.amountMinor < 0)) {
    return { ok: false, error: "A price cannot be negative." }
  }

  if (input.prices.some((price) => !isBdtCurrency(price.currency))) {
    return { ok: false, error: PLAN_BDT_ONLY_ERROR }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => savePlanFromDb(client, input)
    )
  } catch (error) {
    const info = databaseError(error)

    // The function raises 22023 with a message written for an operator, so it is
    // passed through rather than replaced with something vaguer.
    if (info.code === "22023") {
      return { ok: false, error: info.message }
    }

    if (info.code === "42501") {
      return { ok: false, error: "You are not authorized to edit plans." }
    }

    console.error("[admin] could not save the plan:", info.message)
    return { ok: false, error: "Could not save the plan. Try again." }
  }

  // A plan change alters what the dashboard and the public pricing page show.
  revalidatePath("/admin/plans")
  revalidatePath("/dashboard")
  revalidatePath("/")

  return { ok: true }
}

export async function saveFeature(input: {
  key: string
  name: string
  description: string
  valueType: string
  unit: string
  isMetered: boolean
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => saveFeatureFromDb(client, input)
    )
  } catch (error) {
    const info = databaseError(error)

    if (info.code === "22023") {
      return { ok: false, error: info.message }
    }

    // 23505 is the unique key. 23514 also covers the key-format and
    // metered-needs-a-unit checks, so it is not "already taken".
    if (info.code === "23505") {
      return { ok: false, error: "That feature key is already taken." }
    }

    if (info.code === "42501") {
      return { ok: false, error: "You are not authorized to edit features." }
    }

    console.error("[admin] could not save the feature:", info.message)
    return { ok: false, error: "Could not save the feature. Try again." }
  }

  revalidatePath("/admin/plans")

  return { ok: true }
}

// ---------------------------------------------------------------------------
// Marketplace
// ---------------------------------------------------------------------------

export type AdminSyncResult =
  | { ok: true; synced: number }
  | { ok: false; error: string }

/**
 * Publishes anything the catalogue is missing from the compiled registry.
 *
 * Insert-only on the database side, so running it again is harmless and cannot
 * undo an operator's edits.
 */
export async function syncMarketplaceCatalog(): Promise<AdminSyncResult> {
  const user = await requirePlatformAdmin()
  let synced = 0

  try {
    synced = await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => syncMarketplaceCatalogFromDb(client, registryCatalogPayload())
    )
  } catch (error) {
    const info = databaseError(error)

    if (info.code === "42501") {
      return {
        ok: false,
        error: "You are not authorized to edit the catalogue.",
      }
    }

    if (info.code === "22023") {
      return { ok: false, error: info.message }
    }

    console.error(
      "[admin] could not sync the marketplace catalogue:",
      info.message
    )
    return { ok: false, error: "Could not sync the catalogue. Try again." }
  }

  revalidatePath("/admin/marketplace")

  return { ok: true, synced }
}

/**
 * Sets a variant's lifecycle and how it may be obtained. Promoting a variant to
 * PLAN is the action that makes a section premium.
 */
export async function saveMarketplaceVariant(input: {
  variantId: string
  lifecycle: string
  entitlementType: string
  currency: string
  amountMinor: number
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => saveMarketplaceVariantFromDb(client, input)
    )
  } catch (error) {
    const info = databaseError(error)

    if (info.code === "22023") {
      return { ok: false, error: info.message }
    }

    if (info.code === "42501") {
      return {
        ok: false,
        error: "You are not authorized to edit the catalogue.",
      }
    }

    console.error(
      "[admin] could not save the marketplace variant:",
      info.message
    )
    return { ok: false, error: "Could not save the section. Try again." }
  }

  revalidatePath("/admin/marketplace")
  revalidatePath("/dashboard")

  return { ok: true }
}

export async function grantMarketplaceVariant(input: {
  workspaceId: string
  variantId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => grantMarketplaceVariantFromDb(client, input)
    )
  } catch (error) {
    const info = databaseError(error)

    if (info.code === "22023") {
      return { ok: false, error: info.message }
    }

    if (info.code === "42501") {
      return { ok: false, error: "You are not authorized to grant sections." }
    }

    console.error("[admin] could not grant the section:", info.message)
    return { ok: false, error: "Could not grant the section. Try again." }
  }

  revalidatePath("/admin/marketplace")
  revalidatePath("/dashboard")

  return { ok: true }
}

export async function revokeMarketplaceVariant(input: {
  workspaceId: string
  variantId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => revokeMarketplaceVariantFromDb(client, input)
    )
  } catch (error) {
    const info = databaseError(error)

    if (info.code === "22023") {
      return { ok: false, error: info.message }
    }

    if (info.code === "42501") {
      return { ok: false, error: "You are not authorized to revoke sections." }
    }

    console.error("[admin] could not revoke the section:", info.message)
    return { ok: false, error: "Could not revoke the section. Try again." }
  }

  revalidatePath("/admin/marketplace")
  revalidatePath("/dashboard")

  return { ok: true }
}

/**
 * Workspace lookup for the grant screen.
 *
 * The operator guard is what makes a service-actor read appropriate here; the
 * search text is a bound LIKE pattern, never PostgREST filter syntax.
 */
export async function searchWorkspaces(
  query: string
): Promise<AdminWorkspaceOption[]> {
  const user = await requirePlatformAdmin()

  const trimmed = query.trim()

  if (trimmed.length === 0) {
    return []
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, actor: "service" },
      (client) => searchWorkspacesFromDb(client, trimmed)
    )
  } catch (error) {
    console.error(
      "[admin] could not search workspaces:",
      databaseError(error).message
    )
    return []
  }
}

// ---------------------------------------------------------------------------
// Suspension and grants
// ---------------------------------------------------------------------------
// Every one of these calls a SECURITY DEFINER function that re-checks
// is_platform_admin() and writes an audit row. This layer is the panel's side of
// the conversation, not the control: it maps the database's error codes to
// something an operator can act on.

/** The shared error mapping for the operator actions below. */
function mapAdminError(error: unknown, what: string): AdminResult {
  const info = databaseError(error)

  if (info.code === "22023") {
    return { ok: false, error: info.message }
  }

  if (info.code === "42501") {
    return { ok: false, error: "You are not authorized to do that." }
  }

  console.error(`[admin] could not ${what}:`, info.message)
  return { ok: false, error: `Could not ${what}. Try again.` }
}

/**
 * Every surface a workspace's or store's access change touches.
 *
 * The dashboard and storefront are addressed by slug/host, not by the id these
 * actions receive, so the layout scope is used to cover their descendants rather
 * than trying to reconstruct each concrete path here.
 */
function revalidateWorkspaceSurfaces(workspaceId: string) {
  revalidatePath(`/admin/workspaces/${workspaceId}`)
  revalidatePath("/admin/workspaces")
  revalidatePath("/dashboard", "layout")
  revalidatePath("/storefront", "layout")

  // `revalidatePath` does not touch the `unstable_cache` entry the storefront
  // resolver registers under this tag, so a suspension would leave the page
  // serving from cache for its TTL - a suspended storefront still reachable.
  // The zero expiry is the same call publishing uses.
  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })
}

/** The store detail page and its list, when only the store changed. */
function revalidateStoreSurfaces(storeId: string) {
  revalidatePath(`/admin/stores/${storeId}`)
  revalidatePath("/admin/stores")
}

export async function suspendWorkspace(input: {
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A suspension needs a reason." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => suspendWorkspaceFromDb(client, input)
    )
  } catch (error) {
    return mapAdminError(error, "suspend the workspace")
  }

  revalidateWorkspaceSurfaces(input.workspaceId)

  return { ok: true }
}

export async function reactivateWorkspace(input: {
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reactivation needs a reason." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => reactivateWorkspaceFromDb(client, input)
    )
  } catch (error) {
    return mapAdminError(error, "reactivate the workspace")
  }

  revalidateWorkspaceSurfaces(input.workspaceId)

  return { ok: true }
}

export async function suspendProfile(input: {
  userId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A suspension needs a reason." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => suspendProfileFromDb(client, input)
    )
  } catch (error) {
    return mapAdminError(error, "suspend the account")
  }

  revalidatePath(`/admin/users/${input.userId}`)
  revalidatePath("/admin/users")
  revalidatePath("/admin")

  return { ok: true }
}

export async function reactivateProfile(input: {
  userId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reactivation needs a reason." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => reactivateProfileFromDb(client, input)
    )
  } catch (error) {
    return mapAdminError(error, "reactivate the account")
  }

  revalidatePath(`/admin/users/${input.userId}`)
  revalidatePath("/admin/users")
  revalidatePath("/admin")

  return { ok: true }
}

export async function suspendStore(input: {
  storeId: string
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A suspension needs a reason." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        suspendStoreFromDb(client, {
          storeId: input.storeId,
          reason: input.reason,
        })
    )
  } catch (error) {
    return mapAdminError(error, "suspend the store")
  }

  revalidateStoreSurfaces(input.storeId)
  revalidateWorkspaceSurfaces(input.workspaceId)

  return { ok: true }
}

export async function reactivateStore(input: {
  storeId: string
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reactivation needs a reason." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        reactivateStoreFromDb(client, {
          storeId: input.storeId,
          reason: input.reason,
        })
    )
  } catch (error) {
    return mapAdminError(error, "reactivate the store")
  }

  revalidateStoreSurfaces(input.storeId)
  revalidateWorkspaceSurfaces(input.workspaceId)

  return { ok: true }
}

export async function grantFeature(input: {
  workspaceId: string
  featureKey: string
  /** `null` is how the database spells "unlimited" for a numeric feature. */
  value: boolean | number | string | null
  reason: string
  endsAt?: string | null
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.featureKey.trim().length === 0) {
    return { ok: false, error: "Pick a feature to grant." }
  }

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A grant needs a reason." }
  }

  // `NaN` serialises to JSON null, which the database reads as "unlimited" for a
  // numeric feature — a typo would silently grant an unbounded limit. `null` is
  // the only value that is allowed to mean unlimited.
  if (typeof input.value === "number" && !Number.isFinite(input.value)) {
    return { ok: false, error: "That feature takes a number." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => grantFeatureFromDb(client, input)
    )
  } catch (error) {
    return mapAdminError(error, "grant the feature")
  }

  revalidateWorkspaceSurfaces(input.workspaceId)

  return { ok: true }
}

export async function revokeFeature(input: {
  workspaceId: string
  featureKey: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A revocation needs a reason." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => revokeFeatureFromDb(client, input)
    )
  } catch (error) {
    return mapAdminError(error, "revoke the feature")
  }

  revalidateWorkspaceSurfaces(input.workspaceId)

  return { ok: true }
}

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------

/** Surfaces a billing change touches. */
function revalidateBillingSurfaces(subscriptionId: string) {
  revalidatePath("/admin/subscriptions")
  revalidatePath(`/admin/subscriptions/${subscriptionId}`)
  revalidatePath("/admin/payments")
  revalidatePath("/dashboard", "layout")
}

/**
 * Records an offline payment an operator has verified out of band.
 *
 * The amount is sent in minor units and must equal the invoice total — the
 * database refuses a mismatch, so this cannot quietly write off a difference.
 */
export async function recordManualPayment(input: {
  subscriptionId: string
  invoiceId: string
  amountMinor: number
  reference: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) {
    return { ok: false, error: "Enter the amount in minor units." }
  }

  if (input.reference.trim().length === 0) {
    return { ok: false, error: "A payment reference is required." }
  }

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => recordManualPaymentFromDb(client, input)
    )
  } catch (error) {
    return mapAdminError(error, "record the payment")
  }

  revalidateBillingSurfaces(input.subscriptionId)

  return { ok: true }
}

export async function issueInvoice(input: {
  subscriptionId: string
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (input.reason.trim().length > 500) {
    return { ok: false, error: "Keep the reason under 500 characters." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        issueInvoiceFromDb(client, {
          workspaceId: input.workspaceId,
          reason: input.reason,
        })
    )
  } catch (error) {
    return mapAdminError(error, "issue the invoice")
  }

  revalidateBillingSurfaces(input.subscriptionId)

  return { ok: true }
}

export async function cancelSubscription(input: {
  subscriptionId: string
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (input.reason.trim().length > 500) {
    return { ok: false, error: "Keep the reason under 500 characters." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        cancelSubscriptionFromDb(client, {
          workspaceId: input.workspaceId,
          reason: input.reason,
        })
    )
  } catch (error) {
    return mapAdminError(error, "cancel the subscription")
  }

  revalidateBillingSurfaces(input.subscriptionId)

  return { ok: true }
}

export async function reactivateSubscription(input: {
  subscriptionId: string
  workspaceId: string
  periodEnd: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (input.reason.trim().length > 500) {
    return { ok: false, error: "Keep the reason under 500 characters." }
  }

  // A date input gives "YYYY-MM-DD", which `new Date` reads as UTC midnight — so
  // choosing today would be "in the past" by the afternoon, and access would end
  // at the start of the chosen day. The chosen day ends at 23:59:59Z.
  const periodEnd = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(input.periodEnd)
      ? `${input.periodEnd}T23:59:59.999Z`
      : input.periodEnd
  )

  if (Number.isNaN(periodEnd.getTime())) {
    return { ok: false, error: "Enter the date access should run to." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        reactivateSubscriptionFromDb(client, {
          workspaceId: input.workspaceId,
          periodEnd: periodEnd.toISOString(),
          reason: input.reason,
        })
    )
  } catch (error) {
    return mapAdminError(error, "reactivate the subscription")
  }

  revalidateBillingSurfaces(input.subscriptionId)

  return { ok: true }
}

// ---------------------------------------------------------------------------
// Tenant operations
// ---------------------------------------------------------------------------

/** The surfaces a tenant-operation change touches. */
function revalidateTenantSurfaces(workspaceId: string) {
  revalidatePath("/admin/tenants")
  revalidatePath(`/admin/tenants/${workspaceId}`)
  revalidatePath("/admin/jobs")
}

/**
 * Queues a provisioning or schema-migration request.
 *
 * It asks; it does not migrate. Nothing moves a tenant between databases yet.
 * The row is durable and audited so a worker can pick it up, and the registry's
 * storage mode is untouched until a real cutover completes.
 */
export async function requestTenantOperation(input: {
  workspaceId: string
  kind: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (
    input.kind !== "PROVISION_DEDICATED" &&
    input.kind !== "MIGRATE_SCHEMA"
  ) {
    return { ok: false, error: "Unsupported operation." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => requestTenantOperationFromDb(client, input)
    )
  } catch (error) {
    return mapAdminError(error, "queue the operation")
  }

  revalidateTenantSurfaces(input.workspaceId)

  return { ok: true }
}

/** Requeues a failed premium provisioning job; resumes on the next worker run. */
export async function retryProvisioningJob(input: {
  jobId: string
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (input.reason.trim().length > 500) {
    return { ok: false, error: "Keep the reason under 500 characters." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        retryProvisioningJobFromDb(client, {
          jobId: input.jobId,
          reason: input.reason,
        })
    )
  } catch (error) {
    return mapAdminError(error, "retry the provisioning job")
  }

  revalidateTenantSurfaces(input.workspaceId)

  return { ok: true }
}

export async function retryTenantOperation(input: {
  operationId: string
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        retryTenantOperationFromDb(client, {
          operationId: input.operationId,
          reason: input.reason,
        })
    )
  } catch (error) {
    return mapAdminError(error, "retry the operation")
  }

  revalidateTenantSurfaces(input.workspaceId)

  return { ok: true }
}

/**
 * Records an offline marketplace purchase an operator has confirmed.
 *
 * The database requires the amount to equal the section's price (when the
 * catalogue prices it) and writes the PURCHASE library row the install gate
 * reads, so this is the whole of "the workspace now owns it" until online
 * checkout exists.
 */
export async function recordMarketplacePurchase(input: {
  workspaceId: string
  variantId: string
  amountMinor: number
  currency: string
  reference: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) {
    return { ok: false, error: "Enter the amount in minor units." }
  }

  if (input.reference.trim().length === 0) {
    return { ok: false, error: "A payment reference is required." }
  }

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (input.reason.trim().length > 500) {
    return { ok: false, error: "Keep the reason under 500 characters." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) => recordMarketplacePurchaseFromDb(client, input)
    )
  } catch (error) {
    return mapAdminError(error, "record the purchase")
  }

  revalidatePath("/admin/marketplace")
  revalidatePath(`/admin/workspaces/${input.workspaceId}`)
  revalidatePath("/dashboard", "layout")

  return { ok: true }
}

/** Withdraws a queued tenant operation that was requested by mistake. */
export async function cancelTenantOperation(input: {
  operationId: string
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (input.reason.trim().length > 500) {
    return { ok: false, error: "Keep the reason under 500 characters." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        cancelTenantOperationFromDb(client, {
          operationId: input.operationId,
          reason: input.reason,
        })
    )
  } catch (error) {
    return mapAdminError(error, "cancel the operation")
  }

  revalidateTenantSurfaces(input.workspaceId)

  return { ok: true }
}

export async function retryOutboxEvent(input: {
  eventId: string
  reason: string
}): Promise<AdminResult> {
  const user = await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A retry needs a reason." }
  }

  try {
    await withControlPlaneTransaction(
      { userId: user.id, actor: "user" },
      (client) =>
        retryOutboxEventFromDb(client, {
          eventId: input.eventId,
          reason: input.reason,
        })
    )
  } catch (error) {
    return mapAdminError(error, "retry the job")
  }

  revalidatePath("/admin/jobs")

  return { ok: true }
}
