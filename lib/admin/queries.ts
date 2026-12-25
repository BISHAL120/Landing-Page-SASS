import { getCurrentUser } from "@/lib/auth/session"
import { databaseError } from "@/lib/db/errors"
import type { QueryClient } from "@/lib/db/query"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import {
  getAdminOverviewFromDb,
  getJobsSummaryFromDb,
  getPlatformReportFromDb,
  getProfileDetailFromDb,
  getReportingFreshnessFromDb,
  getStoreDetailFromDb,
  getSubscriptionDetailFromDb,
  getTenantDetailFromDb,
  getWorkspaceDetailFromDb,
  listAuditLogFromDb,
  listDomainsFromDb,
  listFeaturesFromDb,
  listMarketplaceCatalogFromDb,
  listMarketplaceGrantsFromDb,
  listOutboxEventsFromDb,
  listPlansFromDb,
  listPlatformPaymentsFromDb,
  listProfilesFromDb,
  listStoresFromDb,
  listSubscriptionsFromDb,
  listTenantsFromDb,
  listWorkspacesFromDb,
  type AdminAuditEntry,
  type AdminDomainRow,
  type AdminFeature,
  type AdminMarketplaceGrant,
  type AdminMarketplaceVariant,
  type AdminOutboxEvent,
  type AdminOverview,
  type AdminPlan,
  type AdminPlatformPayment,
  type AdminProfileDetail,
  type AdminProfileRow,
  type AdminStoreDetail,
  type AdminStoreRow,
  type AdminSubscriptionDetail,
  type AdminSubscriptionRow,
  type AdminTenantDetail,
  type AdminTenantRow,
  type AdminWorkspaceDetail,
  type AdminWorkspaceRow,
  type JobsSummary,
  type PlatformReport,
  type ReportFreshness,
} from "./repository"

export {
  ADMIN_DOMAIN_STATUSES,
  ADMIN_PAGE_SIZE,
  ADMIN_PROVISIONING_STATES,
  ADMIN_STORAGE_MODES,
  ADMIN_STORE_STATUSES,
  ADMIN_SUBSCRIPTION_STATUSES,
  countWithheldOrdersFromDb,
  escapeLike,
} from "./repository"

export type {
  AdminAuditEntry,
  AdminDomainRow,
  AdminDomainStatus,
  AdminFeature,
  AdminGrant,
  AdminInvoice,
  AdminMarketplaceGrant,
  AdminMarketplaceVariant,
  AdminOutboxEvent,
  AdminOverview,
  AdminPlan,
  AdminPlatformPayment,
  AdminPrice,
  AdminProfileDetail,
  AdminProfileRow,
  AdminStoreDetail,
  AdminStoreDomain,
  AdminStorePublication,
  AdminStoreRow,
  AdminStoreStatus,
  AdminSubscriptionDetail,
  AdminSubscriptionRow,
  AdminSubscriptionStatus,
  AdminTenantDetail,
  AdminTenantOperation,
  AdminTenantRow,
  AdminUsage,
  AdminWorkspaceDetail,
  AdminWorkspaceMember,
  AdminWorkspaceRow,
  AdminWorkspaceStore,
  JobsSummary,
  PlatformReport,
  ReportFreshness,
  ReportProviderRow,
} from "./repository"

/**
 * Admin reads.
 *
 * The panel looks across every workspace, while RLS scopes direct table reads to
 * a caller's memberships. Each read therefore runs in a service transaction
 * carrying the operator's `app.user_id` claim: the service actor has the
 * cross-tenant access the panel needs, and the repository's first query asserts
 * `public.is_platform_admin()` so a non-operator is refused by the database.
 *
 * The shape follows the same convention throughout: one read per table, joined in
 * JavaScript, returning `[]` or a zeroed object on failure rather than throwing.
 * An operator looking at a broken list needs the rest of the page to render.
 */

const EMPTY_OVERVIEW: AdminOverview = {
  workspaces: 0,
  stores: 0,
  subscriptionsByPlan: [],
  withheldOrders: 0,
  ordersThisMonth: 0,
}

async function withAdminRead<T>(
  label: string,
  fallback: T,
  run: (client: QueryClient) => Promise<T>
): Promise<T> {
  const user = await getCurrentUser()

  if (!user) {
    return fallback
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, actor: "service" },
      (client) => run(client)
    )
  } catch (error) {
    console.error(`[admin] ${label}:`, databaseError(error).message)
    return fallback
  }
}

export async function listFeatures(): Promise<AdminFeature[]> {
  return withAdminRead("could not read features", [], listFeaturesFromDb)
}

export async function listPlans(): Promise<AdminPlan[]> {
  return withAdminRead("could not read plans", [], listPlansFromDb)
}

export async function getAdminOverview(): Promise<AdminOverview> {
  return withAdminRead(
    "could not read the overview",
    EMPTY_OVERVIEW,
    (client) => getAdminOverviewFromDb(client, new Date())
  )
}

export async function listMarketplaceCatalog(): Promise<
  AdminMarketplaceVariant[]
> {
  return withAdminRead(
    "could not read the marketplace catalogue",
    [],
    listMarketplaceCatalogFromDb
  )
}

export async function listMarketplaceGrants(): Promise<AdminMarketplaceGrant[]> {
  return withAdminRead(
    "could not read marketplace grants",
    [],
    listMarketplaceGrantsFromDb
  )
}

export async function listWorkspaces(input: {
  query?: string
  offset?: number
}): Promise<{ workspaces: AdminWorkspaceRow[]; total: number }> {
  return withAdminRead(
    "could not read workspaces",
    { workspaces: [], total: 0 },
    (client) => listWorkspacesFromDb(client, input)
  )
}

export async function getWorkspaceDetail(
  workspaceId: string
): Promise<AdminWorkspaceDetail | null> {
  return withAdminRead("could not read the workspace", null, (client) =>
    getWorkspaceDetailFromDb(client, workspaceId)
  )
}

export async function listStores(input: {
  query?: string
  status?: string
  offset?: number
}): Promise<{ stores: AdminStoreRow[]; total: number }> {
  return withAdminRead(
    "could not read stores",
    { stores: [], total: 0 },
    (client) => listStoresFromDb(client, input)
  )
}

export async function getStoreDetail(
  storeId: string
): Promise<AdminStoreDetail | null> {
  return withAdminRead("could not read the store", null, (client) =>
    getStoreDetailFromDb(client, storeId)
  )
}

export async function listDomains(input: {
  query?: string
  status?: string
  offset?: number
}): Promise<{ domains: AdminDomainRow[]; total: number }> {
  return withAdminRead(
    "could not read domains",
    { domains: [], total: 0 },
    (client) => listDomainsFromDb(client, input)
  )
}

export async function listSubscriptions(input: {
  status?: string
  offset?: number
}): Promise<{ subscriptions: AdminSubscriptionRow[]; total: number }> {
  return withAdminRead(
    "could not read subscriptions",
    { subscriptions: [], total: 0 },
    (client) => listSubscriptionsFromDb(client, input)
  )
}

export async function getSubscriptionDetail(
  subscriptionId: string
): Promise<AdminSubscriptionDetail | null> {
  return withAdminRead("could not read the subscription", null, (client) =>
    getSubscriptionDetailFromDb(client, subscriptionId)
  )
}

export async function listPlatformPayments(input: {
  context?: string
  status?: string
  offset?: number
}): Promise<{ payments: AdminPlatformPayment[]; total: number }> {
  return withAdminRead(
    "could not read platform payments",
    { payments: [], total: 0 },
    (client) => listPlatformPaymentsFromDb(client, input)
  )
}

export async function listTenants(input: {
  mode?: string
  offset?: number
}): Promise<{ tenants: AdminTenantRow[]; total: number }> {
  return withAdminRead(
    "could not read tenants",
    { tenants: [], total: 0 },
    (client) => listTenantsFromDb(client, input)
  )
}

export async function getTenantDetail(
  workspaceId: string
): Promise<AdminTenantDetail | null> {
  return withAdminRead("could not read the tenant", null, (client) =>
    getTenantDetailFromDb(client, workspaceId)
  )
}

export async function listProfiles(input: {
  query?: string
  offset?: number
}): Promise<{ profiles: AdminProfileRow[]; total: number }> {
  return withAdminRead(
    "could not read profiles",
    { profiles: [], total: 0 },
    (client) => listProfilesFromDb(client, input)
  )
}

export async function getProfileDetail(
  userId: string
): Promise<AdminProfileDetail | null> {
  return withAdminRead("could not read the profile", null, (client) =>
    getProfileDetailFromDb(client, userId)
  )
}

export async function listOutboxEvents(input: {
  status?: "ALL" | "ATTENTION" | "FAILED" | "DEAD_LETTER" | "DELIVERED" | "PENDING"
  offset?: number
}): Promise<{ events: AdminOutboxEvent[]; total: number }> {
  return withAdminRead(
    "could not read outbox events",
    { events: [], total: 0 },
    (client) => listOutboxEventsFromDb(client, input)
  )
}

export async function getJobsSummary(): Promise<JobsSummary> {
  return withAdminRead(
    "could not read the jobs summary",
    {
      pending: 0,
      failed: 0,
      deadLetter: 0,
      delivered: 0,
      unprocessedPaymentEvents: 0,
      failedProvisioning: 0,
    },
    getJobsSummaryFromDb
  )
}

export async function listAuditLog(input: {
  action?: string
  offset?: number
}): Promise<{ entries: AdminAuditEntry[]; total: number }> {
  return withAdminRead(
    "could not read the audit log",
    { entries: [], total: 0 },
    (client) => listAuditLogFromDb(client, input)
  )
}

export async function getReportingFreshness(): Promise<ReportFreshness[]> {
  return withAdminRead(
    "could not read reporting freshness",
    [],
    getReportingFreshnessFromDb
  )
}

export async function getPlatformReport(
  days = 30
): Promise<{ ok: true; data: PlatformReport } | { ok: false; error: string }> {
  const user = await getCurrentUser()

  if (!user) {
    return { ok: false, error: "Not authenticated." }
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, actor: "service" },
      (client) => getPlatformReportFromDb(client, days)
    )
  } catch (error) {
    const info = databaseError(error)
    console.error("[admin] could not read the platform report:", info.message)
    return { ok: false, error: info.message }
  }
}
