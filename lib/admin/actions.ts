"use server"

import { revalidatePath, revalidateTag } from "next/cache"

import { requirePlatformAdmin } from "@/lib/admin/guard"
import { escapeLike } from "@/lib/admin/queries"
import { registryCatalogPayload } from "@/lib/marketplace/catalog"
import { STOREFRONT_CACHE_TAG } from "@/lib/storefront/resolve"
import { createClient } from "@/lib/supabase/server"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * Admin writes.
 *
 * Unlike the reads, these go through the **operator's own session** rather than
 * the service client. The functions they call check `is_platform_admin()`, which
 * reads `auth.uid()` - a service-role call has none, so it would be refused by
 * the very guard that makes them safe.
 *
 * They are still server actions, so the browser cannot reach the functions
 * without a session that passes that check.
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
  await requirePlatformAdmin()

  if (input.name.trim().length === 0) {
    return { ok: false, error: "A plan needs a name." }
  }

  if (input.prices.length === 0) {
    return { ok: false, error: "A plan needs at least one price." }
  }

  if (input.prices.some((price) => price.amountMinor < 0)) {
    return { ok: false, error: "A price cannot be negative." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_save_plan", {
    p_plan_id: input.planId,
    p_name: input.name.trim(),
    p_description: input.description.trim(),
    p_sort_order: input.sortOrder,
    p_prices: input.prices,
    p_entitlements: input.entitlements,
    p_apply_to_subscribers: input.applyToSubscribers,
  })

  if (error) {
    // The function raises 22023 with a message written for an operator, so it is
    // passed through rather than replaced with something vaguer.
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to edit plans." }
    }

    console.error("[admin] could not save the plan:", error.message)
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
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_save_feature", {
    p_key: input.key.trim(),
    p_name: input.name.trim(),
    p_description: input.description.trim(),
    p_value_type: input.valueType,
    p_unit: input.unit.trim(),
    p_is_metered: input.isMetered,
  })

  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    // 23505 is the unique key. 23514 also covers the key-format and
    // metered-needs-a-unit checks, so it is not "already taken".
    if (error.code === "23505") {
      return { ok: false, error: "That feature key is already taken." }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to edit features." }
    }

    console.error("[admin] could not save the feature:", error.message)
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
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { data, error } = await supabase.rpc("admin_sync_marketplace_catalog", {
    p_variants: registryCatalogPayload(),
  })

  if (error) {
    if (error.code === "42501") {
      return {
        ok: false,
        error: "You are not authorized to edit the catalogue.",
      }
    }

    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    console.error(
      "[admin] could not sync the marketplace catalogue:",
      error.message
    )
    return { ok: false, error: "Could not sync the catalogue. Try again." }
  }

  revalidatePath("/admin/marketplace")

  return { ok: true, synced: typeof data === "number" ? data : 0 }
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
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_save_marketplace_variant", {
    p_variant_id: input.variantId,
    p_lifecycle: input.lifecycle,
    p_entitlement_type: input.entitlementType,
    p_currency: input.currency.trim(),
    p_amount_minor: input.amountMinor,
  })

  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "42501") {
      return {
        ok: false,
        error: "You are not authorized to edit the catalogue.",
      }
    }

    console.error(
      "[admin] could not save the marketplace variant:",
      error.message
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
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_grant_marketplace_variant", {
    p_workspace_id: input.workspaceId,
    p_variant_id: input.variantId,
    p_reason: input.reason.trim(),
  })

  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to grant sections." }
    }

    console.error("[admin] could not grant the section:", error.message)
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
  await requirePlatformAdmin()

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_revoke_marketplace_variant", {
    p_workspace_id: input.workspaceId,
    p_variant_id: input.variantId,
    p_reason: input.reason.trim(),
  })

  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    if (error.code === "42501") {
      return { ok: false, error: "You are not authorized to revoke sections." }
    }

    console.error("[admin] could not revoke the section:", error.message)
    return { ok: false, error: "Could not revoke the section. Try again." }
  }

  revalidatePath("/admin/marketplace")
  revalidatePath("/dashboard")

  return { ok: true }
}

export type AdminWorkspaceOption = {
  id: string
  name: string
  slug: string
}

/**
 * Workspace lookup for the grant screen.
 *
 * Two lookups rather than one `.or()` filter: a comma or a bracket in the search
 * text would otherwise be parsed as PostgREST filter syntax rather than searched
 * for. The operator guard is what makes the service client appropriate here.
 */
export async function searchWorkspaces(
  query: string
): Promise<AdminWorkspaceOption[]> {
  await requirePlatformAdmin()

  const trimmed = query.trim()

  if (trimmed.length === 0) {
    return []
  }

  // `%` and `_` are ILIKE wildcards. Escaped so a search for a literal character
  // matches it, and so an operator cannot widen a lookup by accident.
  const pattern = `%${escapeLike(trimmed)}%`

  const supabase = createServiceClient()

  const [bySlug, byName] = await Promise.all([
    supabase
      .from("workspaces")
      .select("id, name, slug")
      .ilike("slug", pattern)
      .limit(10),
    supabase
      .from("workspaces")
      .select("id, name, slug")
      .ilike("name", pattern)
      .limit(10),
  ])

  const merged = new Map<string, AdminWorkspaceOption>()

  for (const row of [...(bySlug.data ?? []), ...(byName.data ?? [])]) {
    merged.set(row.id, { id: row.id, name: row.name, slug: row.slug })
  }

  return [...merged.values()].slice(0, 10)
}

// ---------------------------------------------------------------------------
// Suspension and grants
// ---------------------------------------------------------------------------
// Every one of these calls a SECURITY DEFINER function that re-checks
// is_platform_admin() and writes an audit row. This layer is the panel's side of
// the conversation, not the control: it maps the database's error codes to
// something an operator can act on.

/** The shared error mapping for the operator actions below. */
function mapAdminError(
  error: { code?: string; message: string },
  what: string
): AdminResult {
  if (error.code === "22023") {
    return { ok: false, error: error.message }
  }

  if (error.code === "42501") {
    return { ok: false, error: "You are not authorized to do that." }
  }

  console.error(`[admin] could not ${what}:`, error.message)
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
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A suspension needs a reason." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_suspend_workspace", {
    p_workspace_id: input.workspaceId,
    p_reason: input.reason.trim(),
  })

  if (error) {
    return mapAdminError(error, "suspend the workspace")
  }

  revalidateWorkspaceSurfaces(input.workspaceId)

  return { ok: true }
}

export async function reactivateWorkspace(input: {
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reactivation needs a reason." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_reactivate_workspace", {
    p_workspace_id: input.workspaceId,
    p_reason: input.reason.trim(),
  })

  if (error) {
    return mapAdminError(error, "reactivate the workspace")
  }

  revalidateWorkspaceSurfaces(input.workspaceId)

  return { ok: true }
}

export async function suspendProfile(input: {
  userId: string
  reason: string
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A suspension needs a reason." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_suspend_profile", {
    p_user_id: input.userId,
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reactivation needs a reason." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_reactivate_profile", {
    p_user_id: input.userId,
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A suspension needs a reason." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_suspend_store", {
    p_store_id: input.storeId,
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reactivation needs a reason." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_reactivate_store", {
    p_store_id: input.storeId,
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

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

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_grant_feature", {
    p_workspace_id: input.workspaceId,
    p_feature_key: input.featureKey.trim(),
    p_value: input.value,
    p_reason: input.reason.trim(),
    p_ends_at: input.endsAt ?? undefined,
  })

  if (error) {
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
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A revocation needs a reason." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_revoke_feature", {
    p_workspace_id: input.workspaceId,
    p_feature_key: input.featureKey.trim(),
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

  if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) {
    return { ok: false, error: "Enter the amount in minor units." }
  }

  if (input.reference.trim().length === 0) {
    return { ok: false, error: "A payment reference is required." }
  }

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_record_manual_payment", {
    p_invoice_id: input.invoiceId,
    p_amount_minor: input.amountMinor,
    p_reference: input.reference.trim(),
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (input.reason.trim().length > 500) {
    return { ok: false, error: "Keep the reason under 500 characters." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_issue_invoice", {
    p_workspace_id: input.workspaceId,
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (input.reason.trim().length > 500) {
    return { ok: false, error: "Keep the reason under 500 characters." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_cancel_subscription", {
    p_workspace_id: input.workspaceId,
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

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

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_reactivate_subscription", {
    p_workspace_id: input.workspaceId,
    p_period_end: periodEnd.toISOString(),
    p_reason: input.reason.trim(),
  })

  if (error) {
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
 * It asks; it does not migrate. Nothing moves a tenant between databases yet —
 * that needs the Supabase Management API and a master key for the connection
 * reference. The row is durable and audited so a worker can pick it up, and the
 * registry's storage mode is untouched until a real cutover completes.
 */
export async function requestTenantOperation(input: {
  workspaceId: string
  kind: string
  reason: string
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (
    input.kind !== "PROVISION_DEDICATED" &&
    input.kind !== "MIGRATE_SCHEMA"
  ) {
    return { ok: false, error: "Unsupported operation." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_request_tenant_operation", {
    p_workspace_id: input.workspaceId,
    p_kind: input.kind,
    p_reason: input.reason.trim(),
  })

  if (error) {
    return mapAdminError(error, "queue the operation")
  }

  revalidateTenantSurfaces(input.workspaceId)

  return { ok: true }
}

export async function retryTenantOperation(input: {
  operationId: string
  workspaceId: string
  reason: string
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_retry_tenant_operation", {
    p_operation_id: input.operationId,
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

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

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_record_marketplace_purchase", {
    p_workspace_id: input.workspaceId,
    p_variant_id: input.variantId,
    p_amount_minor: input.amountMinor,
    p_currency: input.currency.trim().toUpperCase(),
    p_reference: input.reference.trim(),
    p_reason: input.reason.trim(),
  })

  if (error) {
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
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A reason is required." }
  }

  if (input.reason.trim().length > 500) {
    return { ok: false, error: "Keep the reason under 500 characters." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_cancel_tenant_operation", {
    p_operation_id: input.operationId,
    p_reason: input.reason.trim(),
  })

  if (error) {
    return mapAdminError(error, "cancel the operation")
  }

  revalidateTenantSurfaces(input.workspaceId)

  return { ok: true }
}

export async function retryOutboxEvent(input: {
  eventId: string
  reason: string
}): Promise<AdminResult> {
  await requirePlatformAdmin()

  if (input.reason.trim().length === 0) {
    return { ok: false, error: "A retry needs a reason." }
  }

  const supabase = await createClient()

  const { error } = await supabase.rpc("admin_retry_outbox_event", {
    p_event_id: input.eventId,
    p_reason: input.reason.trim(),
  })

  if (error) {
    return mapAdminError(error, "retry the job")
  }

  revalidatePath("/admin/jobs")

  return { ok: true }
}
