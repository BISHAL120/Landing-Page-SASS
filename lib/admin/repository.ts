import { analyticsWindow } from "@/lib/analytics/range"
import { DatabaseGuardError } from "@/lib/db/errors"
import {
  query,
  queryOne,
  rpc,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import { toIsoString, toIsoStringOrNull, toNumberOrNull } from "@/lib/db/values"
import { isBdtCurrency } from "@/lib/locale/bd"
import { registryKeys } from "@/lib/marketplace/catalog"

/**
 * Admin reads and writes over the Neon control-plane database.
 *
 * The panel looks across every workspace, and no RLS policy grants an operator
 * membership of every tenant; the callers run these inside a service transaction
 * carrying the operator's `app.user_id` claim. Every function asserts
 * `public.is_platform_admin()` first, so a non-operator context is refused by
 * the database rather than relying only on the page guard. Writes call the
 * audited SECURITY DEFINER RPCs the Supabase-era panel used, except profile
 * suspension, which must also sync the control-plane auth_users row (0003) in
 * the same transaction.
 */

/** Page size for every operator list. Matches the merchant-side lists. */
export const ADMIN_PAGE_SIZE = 25

export const PLAN_BDT_ONLY_ERROR = "Plans can only be priced in BDT."

/**
 * Escapes the LIKE metacharacters in user input.
 *
 * Without this a search for `%` matches everything, and a search for `_` matches
 * any single character. The backslash is escaped first, or it would escape the
 * escapes.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_*]/g, (character) => `\\${character}`)
}

function patternFor(queryText: string): string {
  return `%${escapeLike(queryText)}%`
}

function propertyOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

function dateStringOrNull(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null
  }

  if (typeof value === "string") {
    return value.slice(0, 10)
  }

  return toIsoString(value).slice(0, 10)
}

export async function isPlatformAdminFromDb(
  client: QueryClient
): Promise<boolean> {
  const allowed = await rpcScalar<boolean>(client, "is_platform_admin", [])
  return allowed === true
}

export async function assertPlatformAdminFromDb(
  client: QueryClient
): Promise<void> {
  if (!(await isPlatformAdminFromDb(client))) {
    throw new DatabaseGuardError("42501", "Not authorized")
  }
}

// ---------------------------------------------------------------------------
// Features and plans
// ---------------------------------------------------------------------------

export type AdminPrice = {
  currency: string
  interval: string
  amountMinor: number
}

export type AdminPlan = {
  id: string
  key: string
  name: string
  description: string | null
  sortOrder: number
  lifecycle: string
  versionId: string | null
  version: number | null
  prices: AdminPrice[]
  /** Feature key to value. A null value is unlimited; an absent key is not granted. */
  entitlements: Record<string, unknown>
  subscribers: number
}

export type AdminFeature = {
  key: string
  name: string
  description: string | null
  valueType: string
  unit: string | null
  isMetered: boolean
}

export async function listFeaturesFromDb(
  client: QueryClient
): Promise<AdminFeature[]> {
  await assertPlatformAdminFromDb(client)

  const rows = await query<{
    key: string
    name: string
    description: string | null
    value_type: string
    unit: string | null
    is_metered: boolean
  }>(
    client,
    `select key, name, description, value_type, unit, is_metered
     from public.feature_definitions
     order by is_metered desc, key asc`
  )

  return rows.map((row) => ({
    key: row.key,
    name: row.name,
    description: row.description,
    valueType: row.value_type,
    unit: row.unit,
    isMetered: row.is_metered,
  }))
}

export async function listPlansFromDb(
  client: QueryClient
): Promise<AdminPlan[]> {
  await assertPlatformAdminFromDb(client)

  const [plans, versions, prices, entitlements, subscriptions] =
    await Promise.all([
      query<{
        id: string
        key: string
        name: string
        description: string | null
        sort_order: number
        lifecycle: string
      }>(
        client,
        `select id, key, name, description, sort_order, lifecycle
         from public.plans
         order by sort_order asc`
      ),
      query<{
        id: string
        plan_id: string
        version: number
        lifecycle: string
      }>(
        client,
        `select id, plan_id, version, lifecycle
         from public.plan_versions
         order by version desc`
      ),
      query<{
        plan_version_id: string
        currency: string
        interval: string
        amount_minor: unknown
      }>(
        client,
        `select plan_version_id, currency, interval, amount_minor
         from public.plan_prices
         where active = true`
      ),
      query<{
        plan_version_id: string
        feature_key: string
        value: unknown
      }>(
        client,
        `select plan_version_id, feature_key, value
         from public.plan_entitlements`
      ),
      query<{ plan_version_id: string }>(
        client,
        `select plan_version_id from public.subscriptions`
      ),
    ])

  // The latest version is the live one; older versions are history, and a
  // subscription still pointing at one of those is counted against the plan.
  const latestByPlan = new Map<string, { id: string; version: number }>()

  for (const row of versions) {
    if (!latestByPlan.has(row.plan_id)) {
      latestByPlan.set(row.plan_id, { id: row.id, version: row.version })
    }
  }

  const versionIdsByPlan = new Map<string, Set<string>>()

  for (const row of versions) {
    const set = versionIdsByPlan.get(row.plan_id) ?? new Set<string>()
    set.add(row.id)
    versionIdsByPlan.set(row.plan_id, set)
  }

  return plans.map((plan) => {
    const latest = latestByPlan.get(plan.id) ?? null
    const allVersions = versionIdsByPlan.get(plan.id) ?? new Set<string>()

    return {
      id: plan.id,
      key: plan.key,
      name: plan.name,
      description: plan.description,
      sortOrder: rowNumber(plan.sort_order) ?? 0,
      lifecycle: plan.lifecycle,
      versionId: latest?.id ?? null,
      version: latest?.version ?? null,
      prices: prices
        .filter((row) => row.plan_version_id === latest?.id)
        .map((row) => ({
          currency: row.currency,
          interval: row.interval,
          amountMinor: toNumberOrNull(row.amount_minor) ?? 0,
        })),
      entitlements: Object.fromEntries(
        entitlements
          .filter((row) => row.plan_version_id === latest?.id)
          .map((row) => [row.feature_key, row.value])
      ),
      // Counted across every version of the plan, because a subscriber on an
      // older version is still on this plan.
      subscribers: subscriptions.filter((row) =>
        allVersions.has(row.plan_version_id)
      ).length,
    }
  })
}

function rowNumber(value: unknown): number | null {
  return toNumberOrNull(value)
}

export type AdminWorkspaceOption = {
  id: string
  name: string
  slug: string
}

export async function searchWorkspacesFromDb(
  client: QueryClient,
  queryText: string
): Promise<AdminWorkspaceOption[]> {
  await assertPlatformAdminFromDb(client)

  const trimmed = queryText.trim()

  if (trimmed.length === 0) {
    return []
  }

  const pattern = patternFor(trimmed)

  const [bySlug, byName] = await Promise.all([
    query<AdminWorkspaceOption>(
      client,
      `select id, name, slug
       from public.workspaces
       where slug ilike $1
       order by slug asc
       limit 10`,
      [pattern]
    ),
    query<AdminWorkspaceOption>(
      client,
      `select id, name, slug
       from public.workspaces
       where name ilike $1
       order by name asc
       limit 10`,
      [pattern]
    ),
  ])

  const merged = new Map<string, AdminWorkspaceOption>()

  for (const row of [...bySlug, ...byName]) {
    merged.set(row.id, { id: row.id, name: row.name, slug: row.slug })
  }

  return [...merged.values()].slice(0, 10)
}

// ---------------------------------------------------------------------------
// Overview and platform reporting
// ---------------------------------------------------------------------------

export type AdminOverview = {
  workspaces: number
  stores: number
  subscriptionsByPlan: { planKey: string; planName: string; workspaces: number }[]
  withheldOrders: number
  ordersThisMonth: number
}

export async function countWithheldOrdersFromDb(
  client: QueryClient
): Promise<number> {
  await assertPlatformAdminFromDb(client)

  const value = await rpcScalar<number | string | null>(
    client,
    "count_withheld_orders",
    []
  )

  return toNumberOrNull(value) ?? 0
}

async function safeCount(
  client: QueryClient,
  text: string,
  params: unknown[] = []
): Promise<number> {
  try {
    const row = await queryOne<{ c: unknown }>(client, text, params)
    return toNumberOrNull(row?.c) ?? 0
  } catch {
    return 0
  }
}

export async function getAdminOverviewFromDb(
  client: QueryClient,
  now: Date = new Date()
): Promise<AdminOverview> {
  await assertPlatformAdminFromDb(client)

  const cutoff = new Date(now.getTime() - 30 * 24 * 3600_000)

  const [workspaces, stores, planRows, withheldOrders, orders] =
    await Promise.all([
      safeCount(client, `select count(*)::int as c from public.workspaces`),
      safeCount(client, `select count(*)::int as c from public.stores`),
      query<{
        plan_key: string
        plan_name: string
        workspaces: unknown
      }>(
        client,
        `select p.key as plan_key, p.name as plan_name, count(*)::int as workspaces
         from public.subscriptions s
         join public.plan_versions pv on pv.id = s.plan_version_id
         join public.plans p on p.id = pv.plan_id
         group by p.key, p.name`
      ).catch(() => []),
      countWithheldOrdersFromDb(client).catch((error) => {
        console.error(
          "[admin] could not count withheld orders:",
          error instanceof Error ? error.message : String(error)
        )
        return 0
      }),
      safeCount(
        client,
        `select count(*)::int as c
         from public.orders
         where created_at >= $1`,
        [cutoff.toISOString()]
      ),
    ])

  const subscriptionsByPlan = planRows
    .map((row) => ({
      planKey: row.plan_key,
      planName: row.plan_name,
      workspaces: toNumberOrNull(row.workspaces) ?? 0,
    }))
    .sort((a, b) => a.planName.localeCompare(b.planName))

  return {
    workspaces,
    stores,
    subscriptionsByPlan,
    withheldOrders,
    ordersThisMonth: orders,
  }
}

// ---------------------------------------------------------------------------
// Marketplace
// ---------------------------------------------------------------------------

export type AdminMarketplaceVariant = {
  id: string
  registryKey: string
  component: string
  variant: string
  version: number
  itemName: string
  category: string
  lifecycle: string
  entitlementType: string
  amountMinor: number
  currency: string
  /** False when the compiled registry no longer has this key. */
  inRegistry: boolean
  /** Stores currently using it, and workspaces holding a grant. */
  installations: number
  grants: number
}

export type AdminMarketplaceGrant = {
  workspaceId: string
  workspaceName: string
  workspaceSlug: string
  variantId: string
  registryKey: string
  source: string
  reason: string | null
  acquiredAt: string
}

function countBy(values: (string | null)[]): Map<string, number> {
  const counts = new Map<string, number>()

  for (const value of values) {
    if (!value) continue
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }

  return counts
}

export async function listMarketplaceCatalogFromDb(
  client: QueryClient
): Promise<AdminMarketplaceVariant[]> {
  await assertPlatformAdminFromDb(client)

  const [items, variants, prices, installs, grants] = await Promise.all([
    query<{ id: string; name: string; category: string }>(
      client,
      `select id, name, category from public.marketplace_items`
    ),
    query<{
      id: string
      item_id: string
      component: string
      variant: string
      version: number
      registry_key: string | null
      lifecycle: string
    }>(
      client,
      `select id, item_id, component, variant, version, registry_key, lifecycle
       from public.marketplace_variants`
    ),
    query<{
      variant_id: string
      entitlement_type: string
      currency: string
      amount_minor: unknown
    }>(
      client,
      `select variant_id, entitlement_type, currency, amount_minor
       from public.marketplace_prices
       where active = true and active_to is null
       order by variant_id asc, entitlement_type asc, currency asc`
    ),
    query<{ variant_id: string }>(
      client,
      `select variant_id
       from public.section_installations
       where removed_at is null`
    ),
    query<{ variant_id: string }>(
      client,
      `select variant_id
       from public.workspace_library_items
       where status = 'ACTIVE' and source = 'GRANT'`
    ),
  ])

  const itemById = new Map(items.map((item) => [item.id, item]))
  const priceByVariant = new Map<
    string,
    {
      variant_id: string
      entitlement_type: string
      currency: string
      amount_minor: unknown
    }
  >()

  // The first row per variant wins; the query ordered them, so which one that is
  // does not depend on the planner.
  for (const price of prices) {
    if (!priceByVariant.has(price.variant_id)) {
      priceByVariant.set(price.variant_id, price)
    }
  }

  const known = new Set(registryKeys())
  const installCounts = countBy(installs.map((row) => row.variant_id))
  const grantCounts = countBy(grants.map((row) => row.variant_id))

  return variants
    .map((variant) => {
      const item = itemById.get(variant.item_id)
      const price = priceByVariant.get(variant.id)
      const registryKey = variant.registry_key ?? ""

      return {
        id: variant.id,
        registryKey,
        component: variant.component,
        variant: variant.variant,
        version: variant.version,
        itemName: item?.name ?? registryKey,
        category: item?.category ?? "OTHER",
        lifecycle: variant.lifecycle,
        entitlementType: price?.entitlement_type ?? "FREE",
        amountMinor: toNumberOrNull(price?.amount_minor) ?? 0,
        currency: price?.currency ?? "BDT",
        inRegistry: known.has(registryKey),
        installations: installCounts.get(variant.id) ?? 0,
        grants: grantCounts.get(variant.id) ?? 0,
      }
    })
    .sort((a, b) => a.registryKey.localeCompare(b.registryKey))
}

export async function listMarketplaceGrantsFromDb(
  client: QueryClient
): Promise<AdminMarketplaceGrant[]> {
  await assertPlatformAdminFromDb(client)

  const [library, workspaces, variants] = await Promise.all([
    query<{
      workspace_id: string
      variant_id: string
      source: string
      reason: string | null
      acquired_at: unknown
    }>(
      client,
      `select workspace_id, variant_id, source, reason, acquired_at
       from public.workspace_library_items
       where status = 'ACTIVE' and source in ('GRANT', 'PURCHASE')
       order by acquired_at desc`
    ),
    query<{ id: string; name: string; slug: string }>(
      client,
      `select id, name, slug from public.workspaces`
    ),
    query<{ id: string; registry_key: string | null }>(
      client,
      `select id, registry_key from public.marketplace_variants`
    ),
  ])

  const workspaceById = new Map(
    workspaces.map((workspace) => [workspace.id, workspace])
  )
  const keyByVariant = new Map(
    variants.map((variant) => [variant.id, variant.registry_key])
  )

  return library.flatMap((row) => {
    const workspace = workspaceById.get(row.workspace_id)

    if (!workspace) {
      return []
    }

    return [
      {
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        workspaceSlug: workspace.slug,
        variantId: row.variant_id,
        registryKey: keyByVariant.get(row.variant_id) ?? "removed",
        source: row.source,
        reason: row.reason,
        acquiredAt: toIsoString(row.acquired_at),
      },
    ]
  })
}

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

export type AdminWorkspaceRow = {
  id: string
  name: string
  slug: string
  status: string
  suspendedReason: string | null
  planKey: string | null
  planName: string | null
  stores: number
  members: number
  createdAt: string
}

export type AdminWorkspaceMember = {
  userId: string
  email: string
  fullName: string | null
  role: string
  status: string
}

export type AdminWorkspaceStore = {
  id: string
  name: string
  subdomain: string
  status: string
  createdAt: string
}

export type AdminGrant = {
  id: string
  featureKey: string
  value: unknown
  reason: string
  endsAt: string | null
  createdAt: string
}

export type AdminUsage = {
  resourceKey: string
  used: number
  reserved: number
  hardLimit: number | null
}

export type AdminAuditEntry = {
  id: string
  action: string
  actorEmail: string | null
  targetType: string | null
  targetId: string | null
  details: Record<string, unknown>
  createdAt: string
}

export type AdminWorkspaceDetail = {
  workspace: {
    id: string
    name: string
    slug: string
    status: string
    suspendedReason: string | null
    suspendedAt: string | null
    timezone: string
    createdBy: string
    createdAt: string
  }
  plan: {
    id: string
    key: string
    name: string
    status: string
    currentPeriodEnd: string | null
  } | null
  members: AdminWorkspaceMember[]
  stores: AdminWorkspaceStore[]
  grants: AdminGrant[]
  usage: AdminUsage[]
  audit: AdminAuditEntry[]
}

/** Plan name for every plan version, joined in JS. */
async function loadPlanIndexFromDb(client: QueryClient): Promise<{
  byVersion: Map<string, string>
  names: Map<string, string>
}> {
  const [versions, plans] = await Promise.all([
    query<{ id: string; plan_id: string }>(
      client,
      `select id, plan_id from public.plan_versions`
    ),
    query<{ id: string; key: string; name: string }>(
      client,
      `select id, key, name from public.plans`
    ),
  ])

  const names = new Map(plans.map((plan) => [plan.id, plan.name]))

  return {
    byVersion: new Map(
      versions.map((version) => [
        version.id,
        names.get(version.plan_id) ?? version.plan_id,
      ])
    ),
    names,
  }
}

export async function listWorkspacesFromDb(
  client: QueryClient,
  input: { query?: string; offset?: number }
): Promise<{ workspaces: AdminWorkspaceRow[]; total: number }> {
  await assertPlatformAdminFromDb(client)

  const offset = Math.max(0, input.offset ?? 0)
  const queryText = input.query?.trim() ?? ""
  const pattern = queryText.length > 0 ? patternFor(queryText) : ""

  const [rows, totalRow] = await Promise.all([
    query<{
      id: string
      name: string
      slug: string
      status: string
      suspended_reason: string | null
      created_at: unknown
    }>(
      client,
      `select id, name, slug, status, suspended_reason, created_at
       from public.workspaces
       where ($1::text = '' or slug ilike $2 or name ilike $2)
       order by created_at desc
       limit $3 offset $4`,
      [queryText, pattern, ADMIN_PAGE_SIZE, offset]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.workspaces
       where ($1::text = '' or slug ilike $2 or name ilike $2)`,
      [queryText, pattern]
    ),
  ])

  const ids = rows.map((row) => row.id)
  const total = toNumberOrNull(totalRow?.c) ?? rows.length

  if (ids.length === 0) {
    return { workspaces: [], total }
  }

  const [memberships, stores, subscriptions, planIndex] = await Promise.all([
    query<{ workspace_id: string; c: unknown }>(
      client,
      `select workspace_id, count(*)::int as c
       from public.workspace_memberships
       where workspace_id = any($1::uuid[])
       group by workspace_id`,
      [ids]
    ),
    query<{ workspace_id: string; c: unknown }>(
      client,
      `select workspace_id, count(*)::int as c
       from public.stores
       where workspace_id = any($1::uuid[])
       group by workspace_id`,
      [ids]
    ),
    query<{ workspace_id: string; plan_version_id: string }>(
      client,
      `select workspace_id, plan_version_id
       from public.subscriptions
       where workspace_id = any($1::uuid[])`,
      [ids]
    ),
    loadPlanIndexFromDb(client),
  ])

  const memberCounts = new Map(
    memberships.map((row) => [row.workspace_id, toNumberOrNull(row.c) ?? 0])
  )
  const storeCounts = new Map(
    stores.map((row) => [row.workspace_id, toNumberOrNull(row.c) ?? 0])
  )

  const planByWorkspace = new Map<string, { key: string; name: string }>()

  for (const subscription of subscriptions) {
    const name = planIndex.byVersion.get(subscription.plan_version_id)

    if (name) {
      planByWorkspace.set(subscription.workspace_id, {
        // The version's plan name is enough for the list; the key is the name's
        // uppercase form for the three seeded plans.
        key: name.toUpperCase(),
        name,
      })
    }
  }

  return {
    workspaces: rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      status: row.status,
      suspendedReason: row.suspended_reason,
      planKey: planByWorkspace.get(row.id)?.key ?? null,
      planName: planByWorkspace.get(row.id)?.name ?? null,
      stores: storeCounts.get(row.id) ?? 0,
      members: memberCounts.get(row.id) ?? 0,
      createdAt: toIsoString(row.created_at),
    })),
    total,
  }
}

export async function getWorkspaceDetailFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<AdminWorkspaceDetail | null> {
  await assertPlatformAdminFromDb(client)

  const [workspace, memberships, stores, subscription, grants, usage] =
    await Promise.all([
      queryOne<{
        id: string
        name: string
        slug: string
        status: string
        suspended_reason: string | null
        suspended_at: unknown
        timezone: string
        created_by: string
        created_at: unknown
      }>(
        client,
        `select id, name, slug, status, suspended_reason, suspended_at,
                timezone, created_by, created_at
         from public.workspaces
         where id = $1`,
        [workspaceId]
      ),
      query<{
        user_id: string
        role: string
        status: string
        email: string | null
        full_name: string | null
      }>(
        client,
        `select m.user_id, m.role, m.status, p.email, p.full_name
         from public.workspace_memberships m
         left join public.profiles p on p.id = m.user_id
         where m.workspace_id = $1`,
        [workspaceId]
      ),
      query<{
        id: string
        name: string
        subdomain: string
        status: string
        created_at: unknown
      }>(
        client,
        `select id, name, subdomain, status, created_at
         from public.stores
         where workspace_id = $1
         order by created_at asc`,
        [workspaceId]
      ),
      queryOne<{
        id: string
        plan_version_id: string
        status: string
        current_period_end: unknown
      }>(
        client,
        `select id, plan_version_id, status, current_period_end
         from public.subscriptions
         where workspace_id = $1`,
        [workspaceId]
      ),
      query<{
        id: string
        feature_key: string
        value: unknown
        reason: string
        ends_at: unknown
        created_at: unknown
      }>(
        client,
        `select id, feature_key, value, reason, ends_at, created_at
         from public.entitlement_grants
         where workspace_id = $1 and revoked_at is null
         order by created_at desc`,
        [workspaceId]
      ),
      query<{
        resource_key: string
        used: unknown
        reserved: unknown
        hard_limit: unknown
        period_end: unknown
      }>(
        client,
        `select resource_key, used, reserved, hard_limit, period_end
         from public.usage_counters
         where workspace_id = $1 and period_end > $2`,
        [workspaceId, new Date().toISOString()]
      ),
    ])

  if (!workspace) {
    return null
  }

  const storeIds = stores.map((row) => row.id)

  const auditRows = await query<{
    id: string
    action: string
    actor_email: string | null
    target_type: string | null
    target_id: string | null
    details: unknown
    created_at: unknown
  }>(
    client,
    `select id, action, actor_email, target_type, target_id, details, created_at
     from public.platform_audit_log
     where target_id = any($1::text[])
     order by created_at desc
     limit 20`,
    [[workspaceId, ...storeIds]]
  )

  let plan: AdminWorkspaceDetail["plan"] = null

  if (subscription) {
    const planIndex = await loadPlanIndexFromDb(client)
    const name = planIndex.byVersion.get(subscription.plan_version_id)

    plan = {
      id: subscription.id,
      key: name?.toUpperCase() ?? "UNKNOWN",
      name: name ?? "Unknown plan",
      status: subscription.status,
      currentPeriodEnd: toIsoStringOrNull(subscription.current_period_end),
    }
  }

  return {
    workspace: {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      status: workspace.status,
      suspendedReason: workspace.suspended_reason,
      suspendedAt: toIsoStringOrNull(workspace.suspended_at),
      timezone: workspace.timezone,
      createdBy: workspace.created_by,
      createdAt: toIsoString(workspace.created_at),
    },
    plan,
    members: memberships.map((row) => ({
      userId: row.user_id,
      email: row.email ?? "unknown",
      fullName: row.full_name ?? null,
      role: row.role,
      status: row.status,
    })),
    stores: stores.map((row) => ({
      id: row.id,
      name: row.name,
      subdomain: row.subdomain,
      status: row.status,
      createdAt: toIsoString(row.created_at),
    })),
    grants: grants.map((row) => ({
      id: row.id,
      featureKey: row.feature_key,
      value: row.value,
      reason: row.reason,
      endsAt: toIsoStringOrNull(row.ends_at),
      createdAt: toIsoString(row.created_at),
    })),
    usage: usage.map((row) => ({
      resourceKey: row.resource_key,
      used: toNumberOrNull(row.used) ?? 0,
      reserved: toNumberOrNull(row.reserved) ?? 0,
      hardLimit: toNumberOrNull(row.hard_limit),
    })),
    audit: auditRows.map((row) => ({
      id: row.id,
      action: row.action,
      actorEmail: row.actor_email,
      targetType: row.target_type,
      targetId: row.target_id,
      details: (row.details ?? {}) as Record<string, unknown>,
      createdAt: toIsoString(row.created_at),
    })),
  }
}

// ---------------------------------------------------------------------------
// Stores
// ---------------------------------------------------------------------------

/** The `store_status` enum, in the order an operator would scan them. */
export const ADMIN_STORE_STATUSES = [
  "DRAFT",
  "PUBLISHED",
  "UNPUBLISHED",
  "SUSPENDED",
] as const

export type AdminStoreStatus = (typeof ADMIN_STORE_STATUSES)[number]

export type AdminStoreRow = {
  id: string
  name: string
  subdomain: string
  status: string
  workspaceId: string
  workspaceName: string
  workspaceSlug: string
  createdAt: string
}

export type AdminStorePublication = {
  id: string
  kind: string
  sequence: number
  publishedAt: string
  retiredAt: string | null
}

export type AdminStoreDomain = {
  id: string
  hostname: string
  type: string
  status: string
  isCanonical: boolean
  verifiedAt: string | null
  lastError: string | null
}

export type AdminStoreDetail = {
  store: {
    id: string
    name: string
    subdomain: string
    status: string
    currency: string
    locale: string
    timezone: string
    workspaceId: string
    createdAt: string
  }
  workspace: { id: string; name: string; slug: string; status: string } | null
  page: { id: string; key: string } | null
  publication: AdminStorePublication | null
  domains: AdminStoreDomain[]
  audit: AdminAuditEntry[]
}

export async function listStoresFromDb(
  client: QueryClient,
  input: { query?: string; status?: string; offset?: number }
): Promise<{ stores: AdminStoreRow[]; total: number }> {
  await assertPlatformAdminFromDb(client)

  const offset = Math.max(0, input.offset ?? 0)
  const queryText = input.query?.trim() ?? ""
  const requested = input.status?.trim() ?? ""
  const status: AdminStoreStatus | null = (
    ADMIN_STORE_STATUSES as readonly string[]
  ).includes(requested)
    ? (requested as AdminStoreStatus)
    : null
  const pattern = queryText.length > 0 ? patternFor(queryText) : ""

  const [rows, totalRow] = await Promise.all([
    query<{
      id: string
      name: string
      subdomain: string
      status: string
      workspace_id: string
      created_at: unknown
    }>(
      client,
      `select id, name, subdomain, status, workspace_id, created_at
       from public.stores
       where ($1::text is null or status::text = $1)
         and ($2::text = '' or name ilike $3 or subdomain ilike $3)
       order by created_at desc
       limit $4 offset $5`,
      [status, queryText, pattern, ADMIN_PAGE_SIZE, offset]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.stores
       where ($1::text is null or status::text = $1)
         and ($2::text = '' or name ilike $3 or subdomain ilike $3)`,
      [status, queryText, pattern]
    ),
  ])

  const workspaceIds = [...new Set(rows.map((row) => row.workspace_id))]
  const workspaces =
    workspaceIds.length === 0
      ? []
      : await query<{ id: string; name: string; slug: string }>(
          client,
          `select id, name, slug
           from public.workspaces
           where id = any($1::uuid[])`,
          [workspaceIds]
        )
  const workspaceById = new Map(
    workspaces.map((workspace) => [workspace.id, workspace])
  )

  return {
    stores: rows.map((row) => ({
      id: row.id,
      name: row.name,
      subdomain: row.subdomain,
      status: row.status,
      workspaceId: row.workspace_id,
      workspaceName:
        workspaceById.get(row.workspace_id)?.name ?? "Unknown workspace",
      workspaceSlug: workspaceById.get(row.workspace_id)?.slug ?? "",
      createdAt: toIsoString(row.created_at),
    })),
    total: toNumberOrNull(totalRow?.c) ?? rows.length,
  }
}

export async function getStoreDetailFromDb(
  client: QueryClient,
  storeId: string
): Promise<AdminStoreDetail | null> {
  await assertPlatformAdminFromDb(client)

  const store = await queryOne<{
    id: string
    name: string
    subdomain: string
    status: string
    currency: string
    locale: string
    timezone: string
    workspace_id: string
    created_at: unknown
  }>(
    client,
    `select id, name, subdomain, status, currency, locale, timezone,
            workspace_id, created_at
     from public.stores
     where id = $1`,
    [storeId]
  )

  if (!store) {
    return null
  }

  const [workspace, page, domains, audit] = await Promise.all([
    queryOne<{ id: string; name: string; slug: string; status: string }>(
      client,
      `select id, name, slug, status
       from public.workspaces
       where id = $1`,
      [store.workspace_id]
    ),
    queryOne<{ id: string; key: string; current_publication_id: string | null }>(
      client,
      `select id, key, current_publication_id
       from public.pages
       where store_id = $1 and key = 'main'`,
      [storeId]
    ),
    query<{
      id: string
      hostname: string
      type: string
      status: string
      is_canonical: boolean
      verified_at: unknown
      last_error: string | null
    }>(
      client,
      `select id, hostname, type, status, is_canonical, verified_at, last_error
       from public.domains
       where store_id = $1
       order by is_canonical desc, hostname asc`,
      [storeId]
    ),
    query<{
      id: string
      action: string
      actor_email: string | null
      target_type: string | null
      target_id: string | null
      details: unknown
      created_at: unknown
    }>(
      client,
      `select id, action, actor_email, target_type, target_id, details, created_at
       from public.platform_audit_log
       where target_id = $1
       order by created_at desc
       limit 20`,
      [storeId]
    ),
  ])

  let publication: AdminStorePublication | null = null

  if (page?.current_publication_id) {
    const data = await queryOne<{
      id: string
      kind: string
      sequence: number
      published_at: unknown
      retired_at: unknown
    }>(
      client,
      `select id, kind, sequence, published_at, retired_at
       from public.publications
       where id = $1`,
      [page.current_publication_id]
    )

    if (data) {
      publication = {
        id: data.id,
        kind: data.kind,
        sequence: data.sequence,
        publishedAt: toIsoString(data.published_at),
        retiredAt: toIsoStringOrNull(data.retired_at),
      }
    }
  }

  return {
    store: {
      id: store.id,
      name: store.name,
      subdomain: store.subdomain,
      status: store.status,
      currency: store.currency,
      locale: store.locale,
      timezone: store.timezone,
      workspaceId: store.workspace_id,
      createdAt: toIsoString(store.created_at),
    },
    workspace: workspace
      ? {
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
          status: workspace.status,
        }
      : null,
    page: page ? { id: page.id, key: page.key } : null,
    publication,
    domains: domains.map((row) => ({
      id: row.id,
      hostname: row.hostname,
      type: row.type,
      status: row.status,
      isCanonical: row.is_canonical,
      verifiedAt: toIsoStringOrNull(row.verified_at),
      lastError: row.last_error,
    })),
    audit: audit.map((row) => ({
      id: row.id,
      action: row.action,
      actorEmail: row.actor_email,
      targetType: row.target_type,
      targetId: row.target_id,
      details: (row.details ?? {}) as Record<string, unknown>,
      createdAt: toIsoString(row.created_at),
    })),
  }
}

// ---------------------------------------------------------------------------
// Domains
// ---------------------------------------------------------------------------

/** The `domain_status` enum, in the order an operator would scan them. */
export const ADMIN_DOMAIN_STATUSES = [
  "FAILED",
  "PENDING",
  "VERIFYING",
  "ACTIVE",
  "REMOVED",
] as const

export type AdminDomainStatus = (typeof ADMIN_DOMAIN_STATUSES)[number]

export type AdminDomainRow = {
  id: string
  hostname: string
  type: string
  status: string
  isCanonical: boolean
  verifiedAt: string | null
  lastCheckedAt: string | null
  lastError: string | null
  storeId: string
  storeName: string
  workspaceName: string
}

export async function listDomainsFromDb(
  client: QueryClient,
  input: { query?: string; status?: string; offset?: number }
): Promise<{ domains: AdminDomainRow[]; total: number }> {
  await assertPlatformAdminFromDb(client)

  const offset = Math.max(0, input.offset ?? 0)
  const queryText = input.query?.trim() ?? ""
  const requested = input.status?.trim() ?? ""
  const status: AdminDomainStatus | null = (
    ADMIN_DOMAIN_STATUSES as readonly string[]
  ).includes(requested)
    ? (requested as AdminDomainStatus)
    : null
  const pattern = queryText.length > 0 ? patternFor(queryText) : ""

  const [rows, totalRow] = await Promise.all([
    query<{
      id: string
      hostname: string
      type: string
      status: string
      is_canonical: boolean
      verified_at: unknown
      last_checked_at: unknown
      last_error: string | null
      store_id: string
    }>(
      client,
      `select id, hostname, type, status, is_canonical, verified_at,
              last_checked_at, last_error, store_id
       from public.domains
       where ($1::text is null or status::text = $1)
         and ($2::text = '' or hostname ilike $3)
       order by status asc, hostname asc, id asc
       limit $4 offset $5`,
      [status, queryText, pattern, ADMIN_PAGE_SIZE, offset]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.domains
       where ($1::text is null or status::text = $1)
         and ($2::text = '' or hostname ilike $3)`,
      [status, queryText, pattern]
    ),
  ])

  const storeIds = [...new Set(rows.map((row) => row.store_id))]
  const stores =
    storeIds.length === 0
      ? []
      : await query<{ id: string; name: string; workspace_id: string }>(
          client,
          `select id, name, workspace_id
           from public.stores
           where id = any($1::uuid[])`,
          [storeIds]
        )
  const storeById = new Map(stores.map((store) => [store.id, store]))
  const workspaceIds = [...new Set(stores.map((store) => store.workspace_id))]
  const workspaces =
    workspaceIds.length === 0
      ? []
      : await query<{ id: string; name: string }>(
          client,
          `select id, name
           from public.workspaces
           where id = any($1::uuid[])`,
          [workspaceIds]
        )
  const workspaceById = new Map(
    workspaces.map((workspace) => [workspace.id, workspace])
  )

  return {
    domains: rows.map((row) => {
      const store = storeById.get(row.store_id)

      return {
        id: row.id,
        hostname: row.hostname,
        type: row.type,
        status: row.status,
        isCanonical: row.is_canonical,
        verifiedAt: toIsoStringOrNull(row.verified_at),
        lastCheckedAt: toIsoStringOrNull(row.last_checked_at),
        lastError: row.last_error,
        storeId: row.store_id,
        storeName: store?.name ?? "Unknown store",
        workspaceName: store
          ? (workspaceById.get(store.workspace_id)?.name ?? "Unknown workspace")
          : "Unknown workspace",
      }
    }),
    total: toNumberOrNull(totalRow?.c) ?? rows.length,
  }
}

// ---------------------------------------------------------------------------
// Subscriptions and platform payments
// ---------------------------------------------------------------------------

/** The `subscription_status` enum, ordered the way an operator triages it. */
export const ADMIN_SUBSCRIPTION_STATUSES = [
  "SUSPENDED",
  "PAST_DUE",
  "TRIALING",
  "ACTIVE",
  "CANCELLED",
  "EXPIRED",
] as const

export type AdminSubscriptionStatus =
  (typeof ADMIN_SUBSCRIPTION_STATUSES)[number]

/** The `payment_attempt_status` enum, for the ledger's status filter. */
const PLATFORM_PAYMENT_STATUSES = [
  "CREATED",
  "PENDING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "EXPIRED",
] as const

export type AdminSubscriptionRow = {
  id: string
  workspaceId: string
  workspaceName: string
  workspaceSlug: string
  planName: string | null
  /** Whether the plan costs money — a free plan has nothing to invoice. */
  isPaid: boolean
  status: string
  billingInterval: string
  currentPeriodEnd: string
  cancelsAt: string | null
}

export type AdminInvoice = {
  id: string
  number: string
  status: string
  currency: string
  totalMinor: number
  periodStart: string
  periodEnd: string
  issuedAt: string
  dueAt: string | null
  paidAt: string | null
  paidSource: string | null
  paidReference: string | null
}

export type AdminPlatformPayment = {
  id: string
  context: string
  workspaceId: string
  workspaceName: string
  providerKey: string
  providerReference: string | null
  status: string
  amountMinor: number
  currency: string
  invoiceNumber: string | null
  completedAt: string | null
  createdAt: string
}

export type AdminSubscriptionDetail = {
  subscription: AdminSubscriptionRow
  invoices: AdminInvoice[]
  payments: AdminPlatformPayment[]
}

export async function listSubscriptionsFromDb(
  client: QueryClient,
  input: { status?: string; offset?: number }
): Promise<{ subscriptions: AdminSubscriptionRow[]; total: number }> {
  await assertPlatformAdminFromDb(client)

  const offset = Math.max(0, input.offset ?? 0)
  const requested = input.status?.trim() ?? ""
  const status: AdminSubscriptionStatus | null = (
    ADMIN_SUBSCRIPTION_STATUSES as readonly string[]
  ).includes(requested)
    ? (requested as AdminSubscriptionStatus)
    : null

  const [rows, totalRow] = await Promise.all([
    query<{
      id: string
      workspace_id: string
      status: string
      billing_interval: string
      current_period_end: unknown
      cancellation_effective_at: unknown
      workspace_name: string
      workspace_slug: string
      plan_name: string | null
      is_paid: boolean
    }>(
      client,
      `select s.id, s.workspace_id, s.status::text as status,
              s.billing_interval::text as billing_interval, s.current_period_end,
              s.cancellation_effective_at,
              w.name as workspace_name, w.slug as workspace_slug,
              p.name as plan_name,
              exists(
                select 1
                from public.plan_prices pp
                where pp.plan_version_id = s.plan_version_id
                  and pp.active = true
                  and pp.amount_minor > 0
              ) as is_paid
       from public.subscriptions s
       join public.workspaces w on w.id = s.workspace_id
       left join public.plan_versions pv on pv.id = s.plan_version_id
       left join public.plans p on p.id = pv.plan_id
       where ($1::text is null or s.status::text = $1)
       order by s.current_period_end asc, s.id asc
       limit $2 offset $3`,
      [status, ADMIN_PAGE_SIZE, offset]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.subscriptions s
       where ($1::text is null or s.status::text = $1)`,
      [status]
    ),
  ])

  return {
    subscriptions: rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      workspaceName: row.workspace_name,
      workspaceSlug: row.workspace_slug,
      planName: row.plan_name,
      isPaid: row.is_paid === true,
      status: row.status,
      billingInterval: row.billing_interval,
      currentPeriodEnd: toIsoString(row.current_period_end),
      cancelsAt: toIsoStringOrNull(row.cancellation_effective_at),
    })),
    total: toNumberOrNull(totalRow?.c) ?? rows.length,
  }
}

function toInvoice(row: {
  id: string
  number: string
  status: string
  currency: string
  total_minor: unknown
  period_start: unknown
  period_end: unknown
  issued_at: unknown
  due_at: unknown
  paid_at: unknown
  paid_source: string | null
  paid_reference: string | null
}): AdminInvoice {
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    currency: row.currency,
    totalMinor: toNumberOrNull(row.total_minor) ?? 0,
    periodStart: toIsoString(row.period_start),
    periodEnd: toIsoString(row.period_end),
    issuedAt: toIsoString(row.issued_at),
    dueAt: toIsoStringOrNull(row.due_at),
    paidAt: toIsoStringOrNull(row.paid_at),
    paidSource: row.paid_source,
    paidReference: row.paid_reference,
  }
}

export async function getSubscriptionDetailFromDb(
  client: QueryClient,
  subscriptionId: string
): Promise<AdminSubscriptionDetail | null> {
  await assertPlatformAdminFromDb(client)

  const subscription = await queryOne<{
    id: string
    workspace_id: string
    status: string
    billing_interval: string
    current_period_end: unknown
    cancellation_effective_at: unknown
    workspace_name: string
    workspace_slug: string
    plan_name: string | null
    is_paid: boolean
  }>(
    client,
    `select s.id, s.workspace_id, s.status::text as status,
            s.billing_interval::text as billing_interval, s.current_period_end,
            s.cancellation_effective_at,
            w.name as workspace_name, w.slug as workspace_slug,
            p.name as plan_name,
            exists(
              select 1
              from public.plan_prices pp
              where pp.plan_version_id = s.plan_version_id
                and pp.active = true
                and pp.amount_minor > 0
            ) as is_paid
     from public.subscriptions s
     join public.workspaces w on w.id = s.workspace_id
     left join public.plan_versions pv on pv.id = s.plan_version_id
     left join public.plans p on p.id = pv.plan_id
     where s.id = $1`,
    [subscriptionId]
  )

  if (!subscription) {
    return null
  }

  const invoiceRows = await query<{
    id: string
    number: string
    status: string
    currency: string
    total_minor: unknown
    period_start: unknown
    period_end: unknown
    issued_at: unknown
    due_at: unknown
    paid_at: unknown
    paid_source: string | null
    paid_reference: string | null
  }>(
    client,
    `select id, number, status::text as status, currency, total_minor,
            period_start, period_end, issued_at, due_at, paid_at,
            paid_source, paid_reference
     from public.subscription_invoices
     where subscription_id = $1
     order by period_start desc`,
    [subscriptionId]
  )

  const invoiceIds = invoiceRows.map((invoice) => invoice.id)
  const paymentRows =
    invoiceIds.length === 0
      ? []
      : await query<{
          id: string
          context: string
          workspace_id: string
          provider_key: string
          provider_reference: string | null
          status: string
          amount_minor: unknown
          currency: string
          invoice_id: string | null
          completed_at: unknown
          created_at: unknown
        }>(
          client,
          `select id, context::text as context, workspace_id, provider_key,
                  provider_reference, status::text as status, amount_minor,
                  currency, invoice_id, completed_at, created_at
           from public.platform_payment_attempts
           where invoice_id = any($1::uuid[])
           order by created_at desc`,
          [invoiceIds]
        )

  const invoiceNumberById = new Map(
    invoiceRows.map((invoice) => [invoice.id, invoice.number])
  )

  return {
    subscription: {
      id: subscription.id,
      workspaceId: subscription.workspace_id,
      workspaceName: subscription.workspace_name,
      workspaceSlug: subscription.workspace_slug,
      planName: subscription.plan_name,
      isPaid: subscription.is_paid === true,
      status: subscription.status,
      billingInterval: subscription.billing_interval,
      currentPeriodEnd: toIsoString(subscription.current_period_end),
      cancelsAt: toIsoStringOrNull(subscription.cancellation_effective_at),
    },
    invoices: invoiceRows.map(toInvoice),
    payments: paymentRows.map((row) => ({
      id: row.id,
      context: row.context,
      workspaceId: row.workspace_id,
      workspaceName: subscription.workspace_name,
      providerKey: row.provider_key,
      providerReference: row.provider_reference,
      status: row.status,
      amountMinor: toNumberOrNull(row.amount_minor) ?? 0,
      currency: row.currency,
      invoiceNumber: row.invoice_id
        ? (invoiceNumberById.get(row.invoice_id) ?? null)
        : null,
      completedAt: toIsoStringOrNull(row.completed_at),
      createdAt: toIsoString(row.created_at),
    })),
  }
}

export async function listPlatformPaymentsFromDb(
  client: QueryClient,
  input: { context?: string; status?: string; offset?: number }
): Promise<{ payments: AdminPlatformPayment[]; total: number }> {
  await assertPlatformAdminFromDb(client)

  const offset = Math.max(0, input.offset ?? 0)
  const context =
    input.context === "PLATFORM_BILLING" || input.context === "MARKETPLACE"
      ? input.context
      : null
  const requested = input.status?.trim() ?? ""
  const status = (PLATFORM_PAYMENT_STATUSES as readonly string[]).includes(
    requested
  )
    ? requested
    : null

  const [rows, totalRow] = await Promise.all([
    query<{
      id: string
      context: string
      workspace_id: string
      provider_key: string
      provider_reference: string | null
      status: string
      amount_minor: unknown
      currency: string
      completed_at: unknown
      created_at: unknown
      workspace_name: string | null
      invoice_number: string | null
    }>(
      client,
      `select ppa.id, ppa.context::text as context, ppa.workspace_id,
              ppa.provider_key, ppa.provider_reference,
              ppa.status::text as status, ppa.amount_minor, ppa.currency,
              ppa.completed_at, ppa.created_at,
              w.name as workspace_name, si.number as invoice_number
       from public.platform_payment_attempts ppa
       left join public.workspaces w on w.id = ppa.workspace_id
       left join public.subscription_invoices si on si.id = ppa.invoice_id
       where ($1::text is null or ppa.context::text = $1)
         and ($2::text is null or ppa.status::text = $2)
       order by ppa.created_at desc
       limit $3 offset $4`,
      [context, status, ADMIN_PAGE_SIZE, offset]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.platform_payment_attempts ppa
       where ($1::text is null or ppa.context::text = $1)
         and ($2::text is null or ppa.status::text = $2)`,
      [context, status]
    ),
  ])

  return {
    payments: rows.map((row) => ({
      id: row.id,
      context: row.context,
      workspaceId: row.workspace_id,
      workspaceName: row.workspace_name ?? "Unknown workspace",
      providerKey: row.provider_key,
      providerReference: row.provider_reference,
      status: row.status,
      amountMinor: toNumberOrNull(row.amount_minor) ?? 0,
      currency: row.currency,
      invoiceNumber: row.invoice_number ?? null,
      completedAt: toIsoStringOrNull(row.completed_at),
      createdAt: toIsoString(row.created_at),
    })),
    total: toNumberOrNull(totalRow?.c) ?? rows.length,
  }
}

// ---------------------------------------------------------------------------
// Tenants
// ---------------------------------------------------------------------------

export const ADMIN_STORAGE_MODES = ["DEDICATED", "SHARED"] as const

/** `provisioning_status`, failures first — the order an operator triages in. */
export const ADMIN_PROVISIONING_STATES = [
  "FAILED",
  "REQUESTED",
  "PROVISIONING",
  "MIGRATING",
  "READY",
] as const

export type AdminTenantRow = {
  workspaceId: string
  workspaceName: string
  workspaceSlug: string
  storageMode: string
  provisioningStatus: string
  status: string
  schemaVersion: number
  region: string | null
  provisionedAt: string | null
  retainedUntil: string | null
  lastMigratedAt: string | null
  lastVerifiedAt: string | null
  lastHealthAt: string | null
  lastError: string | null
  openOperations: number
}

export type AdminProvisioningJob = {
  id: string
  kind: string
  status: string
  currentStep: string | null
  attempts: number
  errorCode: string | null
  errorDetail: string | null
  createdAt: string
  completedAt: string | null
}

export type AdminTenantOperation = {
  id: string
  kind: string
  state: string
  targetMode: string | null
  targetSchemaVersion: number | null
  step: string | null
  attempts: number
  progress: number
  errorCode: string | null
  errorDetail: string | null
  reason: string
  requestedBy: string | null
  requestedAt: string
  completedAt: string | null
}

export type AdminTenantDetail = {
  tenant: AdminTenantRow
  operations: AdminTenantOperation[]
  provisioningJobs: AdminProvisioningJob[]
}

const OPEN_TENANT_STATES = ["REQUESTED", "PROVISIONING", "MIGRATING"]

function tenantPriority(status: string): number {
  const index = (ADMIN_PROVISIONING_STATES as readonly string[]).indexOf(status)
  return index === -1 ? 99 : index
}

export async function listTenantsFromDb(
  client: QueryClient,
  input: { mode?: string; offset?: number }
): Promise<{ tenants: AdminTenantRow[]; total: number }> {
  await assertPlatformAdminFromDb(client)

  const offset = Math.max(0, input.offset ?? 0)
  const mode = (ADMIN_STORAGE_MODES as readonly string[]).includes(
    input.mode ?? ""
  )
    ? (input.mode as (typeof ADMIN_STORAGE_MODES)[number])
    : null

  const [rows, totalRow] = await Promise.all([
    query<{
      workspace_id: string
      storage_mode: string
      provisioning_status: string
      status: string
      schema_version: number
      region: string | null
      provisioned_at: unknown
      retained_until: unknown
      last_migrated_at: unknown
      last_verified_at: unknown
      last_health_at: unknown
      last_error: string | null
      workspace_name: string | null
      workspace_slug: string | null
    }>(
      client,
      `select td.workspace_id, td.storage_mode::text as storage_mode,
              td.provisioning_status::text as provisioning_status,
              td.status, td.schema_version, td.region, td.provisioned_at,
              td.retained_until, td.last_migrated_at,
              td.last_verified_at, td.last_health_at, td.last_error,
              w.name as workspace_name, w.slug as workspace_slug
       from public.tenant_databases td
       left join public.workspaces w on w.id = td.workspace_id
       where ($1::text is null or td.storage_mode::text = $1)
       order by td.workspace_id asc
       limit $2 offset $3`,
      [mode, ADMIN_PAGE_SIZE, offset]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.tenant_databases td
       where ($1::text is null or td.storage_mode::text = $1)`,
      [mode]
    ),
  ])

  const workspaceIds = rows.map((row) => row.workspace_id)
  const operations =
    workspaceIds.length === 0
      ? []
      : await query<{ workspace_id: string; c: unknown }>(
          client,
          `select workspace_id, count(*)::int as c
           from public.tenant_operations
           where workspace_id = any($1::uuid[])
             and state::text = any($2::text[])
           group by workspace_id`,
          [workspaceIds, OPEN_TENANT_STATES]
        )
  const openCounts = new Map(
    operations.map((row) => [row.workspace_id, toNumberOrNull(row.c) ?? 0])
  )

  const tenants = rows
    .map((row) => ({
      workspaceId: row.workspace_id,
      workspaceName: row.workspace_name ?? "Unknown workspace",
      workspaceSlug: row.workspace_slug ?? "",
      storageMode: row.storage_mode,
      provisioningStatus: row.provisioning_status,
      status: row.status,
      schemaVersion: toNumberOrNull(row.schema_version) ?? 0,
      region: row.region,
      provisionedAt: toIsoStringOrNull(row.provisioned_at),
      retainedUntil: toIsoStringOrNull(row.retained_until),
      lastMigratedAt: toIsoStringOrNull(row.last_migrated_at),
      lastVerifiedAt: toIsoStringOrNull(row.last_verified_at),
      lastHealthAt: toIsoStringOrNull(row.last_health_at),
      lastError: row.last_error,
      openOperations: openCounts.get(row.workspace_id) ?? 0,
    }))
    .sort(
      (a, b) =>
        tenantPriority(a.provisioningStatus) -
        tenantPriority(b.provisioningStatus)
    )

  return {
    tenants,
    total: toNumberOrNull(totalRow?.c) ?? rows.length,
  }
}

export async function getTenantDetailFromDb(
  client: QueryClient,
  workspaceId: string
): Promise<AdminTenantDetail | null> {
  await assertPlatformAdminFromDb(client)

  const tenant = await queryOne<{
    workspace_id: string
    storage_mode: string
    provisioning_status: string
    status: string
    schema_version: number
    region: string | null
    provisioned_at: unknown
    retained_until: unknown
    last_migrated_at: unknown
    last_verified_at: unknown
    last_health_at: unknown
    last_error: string | null
    workspace_name: string | null
    workspace_slug: string | null
  }>(
    client,
    `select td.workspace_id, td.storage_mode::text as storage_mode,
            td.provisioning_status::text as provisioning_status,
            td.status, td.schema_version, td.region, td.provisioned_at,
            td.retained_until, td.last_migrated_at,
            td.last_verified_at, td.last_health_at, td.last_error,
            w.name as workspace_name, w.slug as workspace_slug
     from public.tenant_databases td
     left join public.workspaces w on w.id = td.workspace_id
     where td.workspace_id = $1`,
    [workspaceId]
  )

  if (!tenant) {
    return null
  }

  const [operations, provisioningJobs, openRow] = await Promise.all([
    query<{
      id: string
      kind: string
      state: string
      target_mode: string | null
      target_schema_version: number | null
      step: string | null
      attempts: number
      progress: number
      error_code: string | null
      error_detail: string | null
      reason: string
      requested_at: unknown
      completed_at: unknown
      requested_by_email: string | null
    }>(
      client,
      `select o.id, o.kind::text as kind, o.state::text as state,
              o.target_mode::text as target_mode, o.target_schema_version,
              o.step, o.attempts, o.progress, o.error_code, o.error_detail,
              o.reason, o.requested_at, o.completed_at,
              p.email as requested_by_email
       from public.tenant_operations o
       left join public.profiles p on p.id = o.requested_by
       where o.workspace_id = $1
       order by o.requested_at desc
       limit 50`,
      [workspaceId]
    ),
    query<{
      id: string
      kind: string
      status: string
      current_step: string | null
      attempts: number
      error_code: string | null
      error_detail: string | null
      created_at: unknown
      completed_at: unknown
    }>(
      client,
      `select id, kind, status, current_step, attempts, error_code,
              error_detail, created_at, completed_at
       from public.provisioning_jobs
       where workspace_id = $1
       order by created_at desc
       limit 20`,
      [workspaceId]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.tenant_operations
       where workspace_id = $1 and state::text = any($2::text[])`,
      [workspaceId, OPEN_TENANT_STATES]
    ),
  ])

  return {
    tenant: {
      workspaceId: tenant.workspace_id,
      workspaceName: tenant.workspace_name ?? "Unknown workspace",
      workspaceSlug: tenant.workspace_slug ?? "",
      storageMode: tenant.storage_mode,
      provisioningStatus: tenant.provisioning_status,
      status: tenant.status,
      schemaVersion: toNumberOrNull(tenant.schema_version) ?? 0,
      region: tenant.region,
      provisionedAt: toIsoStringOrNull(tenant.provisioned_at),
      retainedUntil: toIsoStringOrNull(tenant.retained_until),
      lastMigratedAt: toIsoStringOrNull(tenant.last_migrated_at),
      lastVerifiedAt: toIsoStringOrNull(tenant.last_verified_at),
      lastHealthAt: toIsoStringOrNull(tenant.last_health_at),
      lastError: tenant.last_error,
      openOperations: toNumberOrNull(openRow?.c) ?? 0,
    },
    provisioningJobs: provisioningJobs.map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      currentStep: row.current_step,
      attempts: toNumberOrNull(row.attempts) ?? 0,
      errorCode: row.error_code,
      errorDetail: row.error_detail,
      createdAt: toIsoString(row.created_at),
      completedAt: toIsoStringOrNull(row.completed_at),
    })),
    operations: operations.map((row) => ({
      id: row.id,
      kind: row.kind,
      state: row.state,
      targetMode: row.target_mode,
      targetSchemaVersion: toNumberOrNull(row.target_schema_version),
      step: row.step,
      attempts: toNumberOrNull(row.attempts) ?? 0,
      progress: toNumberOrNull(row.progress) ?? 0,
      errorCode: row.error_code,
      errorDetail: row.error_detail,
      reason: row.reason,
      requestedBy: row.requested_by_email ?? null,
      requestedAt: toIsoString(row.requested_at),
      completedAt: toIsoStringOrNull(row.completed_at),
    })),
  }
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export type AdminProfileRow = {
  id: string
  email: string
  fullName: string | null
  status: string
  suspendedReason: string | null
  workspaces: number
  createdAt: string
}

export type AdminProfileDetail = {
  profile: {
    id: string
    email: string
    fullName: string | null
    status: string
    suspendedReason: string | null
    suspendedAt: string | null
    createdAt: string
  }
  memberships: {
    workspaceId: string
    workspaceName: string
    workspaceSlug: string
    role: string
    status: string
  }[]
  isPlatformAdmin: boolean
  audit: AdminAuditEntry[]
}

export async function listProfilesFromDb(
  client: QueryClient,
  input: { query?: string; offset?: number }
): Promise<{ profiles: AdminProfileRow[]; total: number }> {
  await assertPlatformAdminFromDb(client)

  const offset = Math.max(0, input.offset ?? 0)
  const queryText = input.query?.trim() ?? ""
  const pattern = queryText.length > 0 ? patternFor(queryText) : ""

  const [rows, totalRow] = await Promise.all([
    query<{
      id: string
      email: string
      full_name: string | null
      status: string
      suspended_reason: string | null
      created_at: unknown
    }>(
      client,
      `select id, email, full_name, status::text as status,
              suspended_reason, created_at
       from public.profiles
       where ($1::text = '' or email ilike $2)
       order by created_at desc
       limit $3 offset $4`,
      [queryText, pattern, ADMIN_PAGE_SIZE, offset]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.profiles
       where ($1::text = '' or email ilike $2)`,
      [queryText, pattern]
    ),
  ])

  const ids = rows.map((row) => row.id)
  const total = toNumberOrNull(totalRow?.c) ?? rows.length

  if (ids.length === 0) {
    return { profiles: [], total }
  }

  const memberships = await query<{ user_id: string; c: unknown }>(
    client,
    `select user_id, count(*)::int as c
     from public.workspace_memberships
     where user_id = any($1::uuid[])
     group by user_id`,
    [ids]
  )
  const counts = new Map(
    memberships.map((row) => [row.user_id, toNumberOrNull(row.c) ?? 0])
  )

  return {
    profiles: rows.map((row) => ({
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      status: row.status,
      suspendedReason: row.suspended_reason,
      workspaces: counts.get(row.id) ?? 0,
      createdAt: toIsoString(row.created_at),
    })),
    total,
  }
}

export async function getProfileDetailFromDb(
  client: QueryClient,
  userId: string
): Promise<AdminProfileDetail | null> {
  await assertPlatformAdminFromDb(client)

  const [profile, memberships, platformAdmin, audit] = await Promise.all([
    queryOne<{
      id: string
      email: string
      full_name: string | null
      status: string
      suspended_reason: string | null
      suspended_at: unknown
      created_at: unknown
    }>(
      client,
      `select id, email, full_name, status::text as status,
              suspended_reason, suspended_at, created_at
       from public.profiles
       where id = $1`,
      [userId]
    ),
    query<{
      workspace_id: string
      role: string
      status: string
      workspace_name: string | null
      workspace_slug: string | null
    }>(
      client,
      `select m.workspace_id, m.role::text as role, m.status::text as status,
              w.name as workspace_name, w.slug as workspace_slug
       from public.workspace_memberships m
       left join public.workspaces w on w.id = m.workspace_id
       where m.user_id = $1`,
      [userId]
    ),
    queryOne<{ user_id: string }>(
      client,
      `select user_id
       from public.platform_admins
       where user_id = $1 and revoked_at is null`,
      [userId]
    ),
    query<{
      id: string
      action: string
      actor_email: string | null
      target_type: string | null
      target_id: string | null
      details: unknown
      created_at: unknown
    }>(
      client,
      `select id, action, actor_email, target_type, target_id, details, created_at
       from public.platform_audit_log
       where target_id = $1
       order by created_at desc
       limit 20`,
      [userId]
    ),
  ])

  if (!profile) {
    return null
  }

  return {
    profile: {
      id: profile.id,
      email: profile.email,
      fullName: profile.full_name,
      status: profile.status,
      suspendedReason: profile.suspended_reason,
      suspendedAt: toIsoStringOrNull(profile.suspended_at),
      createdAt: toIsoString(profile.created_at),
    },
    memberships: memberships.map((row) => ({
      workspaceId: row.workspace_id,
      workspaceName: row.workspace_name ?? "Unknown workspace",
      workspaceSlug: row.workspace_slug ?? "",
      role: row.role,
      status: row.status,
    })),
    isPlatformAdmin: Boolean(platformAdmin),
    audit: audit.map((row) => ({
      id: row.id,
      action: row.action,
      actorEmail: row.actor_email,
      targetType: row.target_type,
      targetId: row.target_id,
      details: (row.details ?? {}) as Record<string, unknown>,
      createdAt: toIsoString(row.created_at),
    })),
  }
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

export type AdminOutboxEvent = {
  id: string
  topic: string
  workspaceId: string
  workspaceName: string
  storeId: string | null
  status: string
  attempts: number
  lastError: string | null
  availableAt: string
  createdAt: string
  deliveredAt: string | null
}

export type JobsSummary = {
  pending: number
  failed: number
  deadLetter: number
  delivered: number
  unprocessedPaymentEvents: number
  failedProvisioning: number
}

export async function listOutboxEventsFromDb(
  client: QueryClient,
  input: {
    status?: "ALL" | "ATTENTION" | "FAILED" | "DEAD_LETTER" | "DELIVERED" | "PENDING"
    offset?: number
  }
): Promise<{ events: AdminOutboxEvent[]; total: number }> {
  await assertPlatformAdminFromDb(client)

  const offset = Math.max(0, input.offset ?? 0)
  const status = input.status ?? "ATTENTION"

  const filter = `(
    $1::text = 'ALL'
    or ($1::text = 'ATTENTION' and status::text in ('FAILED', 'DEAD_LETTER'))
    or ($1::text not in ('ALL', 'ATTENTION') and status::text = $1)
  )`

  const [rows, totalRow] = await Promise.all([
    query<{
      id: string
      topic: string
      workspace_id: string
      store_id: string | null
      status: string
      attempts: unknown
      last_error: string | null
      available_at: unknown
      created_at: unknown
      delivered_at: unknown
    }>(
      client,
      `select id, topic, workspace_id, store_id, status::text as status,
              attempts, last_error, available_at, created_at, delivered_at
       from public.tenant_outbox_events
       where ${filter}
       order by created_at desc
       limit $2 offset $3`,
      [status, ADMIN_PAGE_SIZE, offset]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.tenant_outbox_events
       where ${filter}`,
      [status]
    ),
  ])

  const workspaceIds = [...new Set(rows.map((row) => row.workspace_id))]
  const workspaces =
    workspaceIds.length === 0
      ? []
      : await query<{ id: string; name: string }>(
          client,
          `select id, name from public.workspaces where id = any($1::uuid[])`,
          [workspaceIds]
        )
  const nameById = new Map(workspaces.map((row) => [row.id, row.name]))

  return {
    events: rows.map((row) => ({
      id: row.id,
      topic: row.topic,
      workspaceId: row.workspace_id,
      workspaceName: nameById.get(row.workspace_id) ?? "Unknown workspace",
      storeId: row.store_id,
      status: row.status,
      attempts: toNumberOrNull(row.attempts) ?? 0,
      lastError: row.last_error,
      availableAt: toIsoString(row.available_at),
      createdAt: toIsoString(row.created_at),
      deliveredAt: toIsoStringOrNull(row.delivered_at),
    })),
    total: toNumberOrNull(totalRow?.c) ?? rows.length,
  }
}

export async function getJobsSummaryFromDb(
  client: QueryClient
): Promise<JobsSummary> {
  await assertPlatformAdminFromDb(client)

  const [outbox, paymentEvents, provisioningDatabases, provisioningOperations] =
    await Promise.all([
      queryOne<{
        pending: unknown
        failed: unknown
        dead_letter: unknown
        delivered: unknown
      }>(
        client,
        `select
           count(*) filter (where status::text = 'PENDING')::int as pending,
           count(*) filter (where status::text = 'FAILED')::int as failed,
           count(*) filter (where status::text = 'DEAD_LETTER')::int as dead_letter,
           count(*) filter (where status::text = 'DELIVERED')::int as delivered
         from public.tenant_outbox_events`
      ),
      queryOne<{ c: unknown }>(
        client,
        `select count(*)::int as c
         from public.payment_events
         where processed_at is null`
      ),
      queryOne<{ c: unknown }>(
        client,
        `select count(*)::int as c
         from public.tenant_databases
         where provisioning_status::text = 'FAILED'`
      ),
      queryOne<{ c: unknown }>(
        client,
        `select count(*)::int as c
         from public.tenant_operations
         where state::text = 'FAILED'`
      ),
    ])

  return {
    pending: toNumberOrNull(outbox?.pending) ?? 0,
    failed: toNumberOrNull(outbox?.failed) ?? 0,
    deadLetter: toNumberOrNull(outbox?.dead_letter) ?? 0,
    delivered: toNumberOrNull(outbox?.delivered) ?? 0,
    unprocessedPaymentEvents: toNumberOrNull(paymentEvents?.c) ?? 0,
    failedProvisioning:
      (toNumberOrNull(provisioningDatabases?.c) ?? 0) +
      (toNumberOrNull(provisioningOperations?.c) ?? 0),
  }
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export async function listAuditLogFromDb(
  client: QueryClient,
  input: { action?: string; offset?: number }
): Promise<{ entries: AdminAuditEntry[]; total: number }> {
  await assertPlatformAdminFromDb(client)

  const offset = Math.max(0, input.offset ?? 0)
  const action = input.action?.trim() ?? ""
  const pattern = action.length > 0 ? `${escapeLike(action)}%` : ""

  const [rows, totalRow] = await Promise.all([
    query<{
      id: string
      action: string
      actor_email: string | null
      target_type: string | null
      target_id: string | null
      details: unknown
      created_at: unknown
    }>(
      client,
      `select id, action, actor_email, target_type, target_id, details, created_at
       from public.platform_audit_log
       where ($1::text = '' or action ilike $2)
       order by created_at desc
       limit $3 offset $4`,
      [action, pattern, ADMIN_PAGE_SIZE, offset]
    ),
    queryOne<{ c: unknown }>(
      client,
      `select count(*)::int as c
       from public.platform_audit_log
       where ($1::text = '' or action ilike $2)`,
      [action, pattern]
    ),
  ])

  return {
    entries: rows.map((row) => ({
      id: row.id,
      action: row.action,
      actorEmail: row.actor_email,
      targetType: row.target_type,
      targetId: row.target_id,
      details: (row.details ?? {}) as Record<string, unknown>,
      createdAt: toIsoString(row.created_at),
    })),
    total: toNumberOrNull(totalRow?.c) ?? rows.length,
  }
}

// ---------------------------------------------------------------------------
// Platform reporting
// ---------------------------------------------------------------------------

export type ReportFreshness = {
  name: string
  lastDay: string | null
  lastRunAt: string | null
  note: string | null
}

async function loadReportingFreshnessFromDb(
  client: QueryClient
): Promise<ReportFreshness[]> {
  const rows = await rpc<{
    name: string
    last_day: unknown
    last_run_at: unknown
    note: string | null
  }>(client, "get_reporting_freshness", [])

  return rows.map((row) => ({
    name: row.name,
    lastDay: dateStringOrNull(row.last_day),
    lastRunAt: toIsoStringOrNull(row.last_run_at),
    note: propertyOrNull(row.note),
  }))
}

export async function getReportingFreshnessFromDb(
  client: QueryClient
): Promise<ReportFreshness[]> {
  await assertPlatformAdminFromDb(client)

  try {
    return await loadReportingFreshnessFromDb(client)
  } catch {
    return []
  }
}

export type ReportProviderRow = {
  providerKey: string
  attempts: number
  succeeded: number
  failed: number
  expired: number
  /** Succeeded payments only, keyed by currency. */
  amountByCurrency: Record<string, number>
}

export type PlatformReport = {
  from: string
  to: string
  providers: ReportProviderRow[]
  daily: {
    day: string
    succeeded: number
    failed: number
    amountByCurrency: Record<string, number>
  }[]
  counts: {
    activeWorkspaces: number
    publishedStores: number
    paidOrders: number
  }
  freshness: ReportFreshness[]
}

function numberMap(value: unknown): Record<string, number> {
  let parsed = value

  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown
    } catch {
      return {}
    }
  }

  if (typeof parsed !== "object" || parsed === null) {
    return {}
  }

  return Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>)
      .map(([key, amount]) => [key, Number(amount)] as const)
      .filter(([, amount]) => Number.isFinite(amount))
  )
}

export async function getPlatformReportFromDb(
  client: QueryClient,
  days = 30
): Promise<{ ok: true; data: PlatformReport } | { ok: false; error: string }> {
  await assertPlatformAdminFromDb(client)

  const { from, to } = analyticsWindow(days)

  let rows: {
    provider_key: string
    day: unknown
    attempts: unknown
    succeeded: unknown
    failed: unknown
    expired: unknown
    amount_by_currency: unknown
  }[]

  try {
    rows = await query<{
      provider_key: string
      day: unknown
      attempts: unknown
      succeeded: unknown
      failed: unknown
      expired: unknown
      amount_by_currency: unknown
    }>(
      client,
      `select provider_key, day, attempts, succeeded, failed, expired,
              amount_by_currency
       from public.report_payment_provider_daily
       where day >= $1::date and day <= $2::date
       order by day asc`,
      [from, to]
    )
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  const [activeWorkspaces, publishedStores, paidOrders, freshness] =
    await Promise.all([
      safeCount(
        client,
        `select count(*)::int as c
         from public.workspaces
         where status::text = 'ACTIVE'`
      ),
      safeCount(
        client,
        `select count(*)::int as c
         from public.stores
         where status::text = 'PUBLISHED'`
      ),
      safeCount(
        client,
        `select count(*)::int as c
         from public.orders
         where paid_at is not null and paid_at >= $1`,
        [`${from}T00:00:00Z`]
      ),
      loadReportingFreshnessFromDb(client).catch(() => []),
    ])

  const byProvider = new Map<string, ReportProviderRow>()
  const byDay = new Map<
    string,
    {
      day: string
      succeeded: number
      failed: number
      amountByCurrency: Record<string, number>
    }
  >()

  for (const row of rows) {
    const day = dateStringOrNull(row.day) ?? ""
    const attempts = toNumberOrNull(row.attempts) ?? 0
    const succeeded = toNumberOrNull(row.succeeded) ?? 0
    const failed = toNumberOrNull(row.failed) ?? 0
    const expired = toNumberOrNull(row.expired) ?? 0
    const amounts = numberMap(row.amount_by_currency)

    const provider = byProvider.get(row.provider_key) ?? {
      providerKey: row.provider_key,
      attempts: 0,
      succeeded: 0,
      failed: 0,
      expired: 0,
      amountByCurrency: {},
    }

    provider.attempts += attempts
    provider.succeeded += succeeded
    provider.failed += failed
    provider.expired += expired

    for (const [currency, amount] of Object.entries(amounts)) {
      provider.amountByCurrency[currency] =
        (provider.amountByCurrency[currency] ?? 0) + amount
    }

    byProvider.set(row.provider_key, provider)

    const dayEntry = byDay.get(day) ?? {
      day,
      succeeded: 0,
      failed: 0,
      amountByCurrency: {},
    }

    dayEntry.succeeded += succeeded
    dayEntry.failed += failed

    for (const [currency, amount] of Object.entries(amounts)) {
      dayEntry.amountByCurrency[currency] =
        (dayEntry.amountByCurrency[currency] ?? 0) + amount
    }

    byDay.set(day, dayEntry)
  }

  return {
    ok: true,
    data: {
      from,
      to,
      providers: [...byProvider.values()].sort(
        (a, b) => b.succeeded - a.succeeded
      ),
      daily: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
      counts: {
        activeWorkspaces,
        publishedStores,
        paidOrders,
      },
      freshness,
    },
  }
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export async function savePlanFromDb(
  client: QueryClient,
  input: {
    planId: string
    name: string
    description: string
    sortOrder: number
    prices: AdminPrice[]
    entitlements: Record<string, number | boolean | string | null>
    applyToSubscribers: boolean
  }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  if (input.prices.some((price) => !isBdtCurrency(price.currency))) {
    throw new DatabaseGuardError("22023", PLAN_BDT_ONLY_ERROR)
  }

  await rpc(client, "admin_save_plan", [
    input.planId,
    input.name.trim(),
    input.description.trim(),
    input.sortOrder,
    JSON.stringify(input.prices),
    JSON.stringify(input.entitlements),
    input.applyToSubscribers,
  ])
}

export async function saveFeatureFromDb(
  client: QueryClient,
  input: {
    key: string
    name: string
    description: string
    valueType: string
    unit: string
    isMetered: boolean
  }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_save_feature", [
    input.key.trim(),
    input.name.trim(),
    input.description.trim(),
    input.valueType,
    input.unit.trim(),
    input.isMetered,
  ])
}

export async function syncMarketplaceCatalogFromDb(
  client: QueryClient,
  variants: unknown[]
): Promise<number> {
  await assertPlatformAdminFromDb(client)

  const value = await rpcScalar<number | string | null>(
    client,
    "admin_sync_marketplace_catalog",
    [JSON.stringify(variants)]
  )

  return toNumberOrNull(value) ?? 0
}

export async function saveMarketplaceVariantFromDb(
  client: QueryClient,
  input: {
    variantId: string
    lifecycle: string
    entitlementType: string
    currency: string
    amountMinor: number
  }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_save_marketplace_variant", [
    input.variantId,
    input.lifecycle,
    input.entitlementType,
    input.currency.trim(),
    input.amountMinor,
  ])
}

export async function grantMarketplaceVariantFromDb(
  client: QueryClient,
  input: { workspaceId: string; variantId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_grant_marketplace_variant", [
    input.workspaceId,
    input.variantId,
    input.reason.trim(),
  ])
}

export async function revokeMarketplaceVariantFromDb(
  client: QueryClient,
  input: { workspaceId: string; variantId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_revoke_marketplace_variant", [
    input.workspaceId,
    input.variantId,
    input.reason.trim(),
  ])
}

export async function suspendWorkspaceFromDb(
  client: QueryClient,
  input: { workspaceId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_suspend_workspace", [
    input.workspaceId,
    input.reason.trim(),
  ])
}

export async function reactivateWorkspaceFromDb(
  client: QueryClient,
  input: { workspaceId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_reactivate_workspace", [
    input.workspaceId,
    input.reason.trim(),
  ])
}

/**
 * Suspends an account across both control-plane records in one transaction.
 *
 * The baseline RPC flips `profiles.status` and writes the audit row; the auth
 * layer's session guard reads `auth_users.status` (0003), so the same
 * transaction updates that row too. The RPC runs first so its validation
 * (unknown account, self-suspension, reason) aborts before anything else is
 * touched. `auth_users` grants writes only to the service actor, so the claim is
 * raised for that one parameterised update inside the already-authorized
 * operator transaction.
 */
export async function suspendProfileFromDb(
  client: QueryClient,
  input: { userId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  const reason = input.reason.trim()

  await rpc(client, "admin_suspend_profile", [input.userId, reason])
  await query(client, "select set_config($1, $2, true)", [
    "app.actor",
    "service",
  ])
  await query(
    client,
    `update public.auth_users
     set status = 'SUSPENDED',
         suspended_at = now(),
         suspended_reason = $2
     where id = $1`,
    [input.userId, reason]
  )
}

export async function reactivateProfileFromDb(
  client: QueryClient,
  input: { userId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  const reason = input.reason.trim()

  await rpc(client, "admin_reactivate_profile", [input.userId, reason])
  await query(client, "select set_config($1, $2, true)", [
    "app.actor",
    "service",
  ])
  await query(
    client,
    `update public.auth_users
     set status = 'ACTIVE',
         suspended_at = null,
         suspended_reason = null
     where id = $1`,
    [input.userId]
  )
}

export async function suspendStoreFromDb(
  client: QueryClient,
  input: { storeId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_suspend_store", [
    input.storeId,
    input.reason.trim(),
  ])
}

export async function reactivateStoreFromDb(
  client: QueryClient,
  input: { storeId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_reactivate_store", [
    input.storeId,
    input.reason.trim(),
  ])
}

export async function grantFeatureFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    featureKey: string
    value: boolean | number | string | null
    reason: string
    endsAt?: string | null
  }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_grant_feature", [
    input.workspaceId,
    input.featureKey.trim(),
    JSON.stringify(input.value),
    input.reason.trim(),
    input.endsAt ?? null,
  ])
}

export async function revokeFeatureFromDb(
  client: QueryClient,
  input: { workspaceId: string; featureKey: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_revoke_feature", [
    input.workspaceId,
    input.featureKey.trim(),
    input.reason.trim(),
  ])
}

export async function recordManualPaymentFromDb(
  client: QueryClient,
  input: {
    invoiceId: string
    amountMinor: number
    reference: string
    reason: string
  }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_record_manual_payment", [
    input.invoiceId,
    input.amountMinor,
    input.reference.trim(),
    input.reason.trim(),
  ])
}

export async function issueInvoiceFromDb(
  client: QueryClient,
  input: { workspaceId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_issue_invoice", [
    input.workspaceId,
    input.reason.trim(),
  ])
}

export async function cancelSubscriptionFromDb(
  client: QueryClient,
  input: { workspaceId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_cancel_subscription", [
    input.workspaceId,
    input.reason.trim(),
  ])
}

export async function reactivateSubscriptionFromDb(
  client: QueryClient,
  input: { workspaceId: string; periodEnd: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_reactivate_subscription", [
    input.workspaceId,
    input.periodEnd,
    input.reason.trim(),
  ])
}

export async function requestTenantOperationFromDb(
  client: QueryClient,
  input: { workspaceId: string; kind: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_request_tenant_operation", [
    input.workspaceId,
    input.kind,
    input.reason.trim(),
  ])
}

export async function retryTenantOperationFromDb(
  client: QueryClient,
  input: { operationId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_retry_tenant_operation", [
    input.operationId,
    input.reason.trim(),
  ])
}

/**
 * Requeues a failed premium provisioning job.
 *
 * The job's next worker run resumes from its completed steps; nothing is
 * migrated by this call. Connection strings are never selected or returned.
 */
export async function retryProvisioningJobFromDb(
  client: QueryClient,
  input: { jobId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  const reason = input.reason.trim()

  if (reason.length === 0) {
    throw new DatabaseGuardError("22023", "A reason is required")
  }

  if (reason.length > 500) {
    throw new DatabaseGuardError(
      "22023",
      "Keep the reason under 500 characters"
    )
  }

  await query(client, "select set_config($1, $2, true)", [
    "app.actor",
    "service",
  ])

  const updated = await query<{ workspace_id: string; kind: string }>(
    client,
    `update public.provisioning_jobs
     set status = 'pending',
         current_step = null,
         attempts = 0,
         error_code = null,
         error_detail = null
     where id = $1 and status = 'failed'
     returning workspace_id, kind`,
    [input.jobId]
  )

  const job = updated[0]
  if (!job) {
    throw new DatabaseGuardError(
      "22023",
      "Only a failed provisioning job can be retried"
    )
  }

  await query(
    client,
    `insert into public.platform_audit_log
       (actor_id, actor_email, action, target_type, target_id, details)
     values (public.app_current_user_id(), public.app_current_email(),
             'tenant.provisioning_retried', 'workspace', $1,
             jsonb_build_object('jobId', $2::text, 'kind', $3::text,
                                'reason', $4::text))`,
    [job.workspace_id, input.jobId, job.kind, reason]
  )
}

export async function recordMarketplacePurchaseFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    variantId: string
    amountMinor: number
    currency: string
    reference: string
    reason: string
  }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_record_marketplace_purchase", [
    input.workspaceId,
    input.variantId,
    input.amountMinor,
    input.currency.trim().toUpperCase(),
    input.reference.trim(),
    input.reason.trim(),
  ])
}

export async function cancelTenantOperationFromDb(
  client: QueryClient,
  input: { operationId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_cancel_tenant_operation", [
    input.operationId,
    input.reason.trim(),
  ])
}

export async function retryOutboxEventFromDb(
  client: QueryClient,
  input: { eventId: string; reason: string }
): Promise<void> {
  await assertPlatformAdminFromDb(client)

  await rpc(client, "admin_retry_outbox_event", [
    input.eventId,
    input.reason.trim(),
  ])
}
