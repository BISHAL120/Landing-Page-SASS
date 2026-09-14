import { analyticsWindow } from "@/lib/analytics/range"
import { registryKeys } from "@/lib/marketplace/catalog"
import { createClient } from "@/lib/supabase/server"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * Admin reads.
 *
 * Deliberately the service client. The panel looks across every workspace, and the
 * RLS on `subscriptions` scopes reads to workspaces the caller belongs to - an
 * operator is a member of none of them. The authorization is `requirePlatformAdmin`
 * in the caller, and every function here is server-only.
 *
 * The shape follows the same convention throughout: one read per table, joined in
 * JavaScript, returning `[]` or a zeroed object on failure rather than throwing.
 * An operator looking at a broken list needs the rest of the page to render.
 */

/** Page size for every operator list. Matches the merchant-side lists. */
export const ADMIN_PAGE_SIZE = 25

/**
 * Escapes the LIKE metacharacters in user input.
 *
 * Without this a search for `%` matches everything, and a search for `_` matches
 * any single character. The backslash is escaped first, or it would escape the
 * escapes. `*` is PostgREST's own wildcard - it rewrites it to `%` before the
 * pattern reaches Postgres - so it has to be escaped here too or a search for it
 * would widen the match.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_*]/g, (character) => `\\${character}`)
}

/**
 * A `%…%` pattern for one field of a PostgREST `.or()` filter.
 *
 * The value is double-quoted, or a comma or parenthesis in the search text would
 * be parsed as filter syntax rather than searched for. Inside the quotes only the
 * backslash and the double quote need neutralising, which is why these are added
 * on top of the LIKE escaping above.
 */
function escapeOrValue(value: string): string {
  return `"%${escapeLike(value).replace(/"/g, '\\"')}%"`
}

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

export type AdminOverview = {
  workspaces: number
  stores: number
  subscriptionsByPlan: { planKey: string; planName: string; workspaces: number }[]
  withheldOrders: number
  ordersThisMonth: number
}

export async function listFeatures(): Promise<AdminFeature[]> {
  const supabase = createServiceClient()

  const { data, error } = await supabase
    .from("feature_definitions")
    .select("key, name, description, value_type, unit, is_metered")
    .order("is_metered", { ascending: false })
    .order("key")

  if (error || !data) {
    return []
  }

  return data.map((row) => ({
    key: row.key,
    name: row.name,
    description: row.description,
    valueType: row.value_type,
    unit: row.unit,
    isMetered: row.is_metered,
  }))
}

/**
 * Every plan with its latest version, prices, entitlements and subscriber count.
 *
 * One read per table rather than a join per plan: three plans is not a scale
 * problem, and assembling it here keeps the shape the editor needs in one place.
 */
export async function listPlans(): Promise<AdminPlan[]> {
  const supabase = createServiceClient()

  const [plans, versions, prices, entitlements, subscriptions] = await Promise.all([
    supabase.from("plans").select("id, key, name, description, sort_order, lifecycle").order("sort_order"),
    supabase.from("plan_versions").select("id, plan_id, version, lifecycle").order("version", { ascending: false }),
    supabase.from("plan_prices").select("plan_version_id, currency, interval, amount_minor").eq("active", true),
    supabase.from("plan_entitlements").select("plan_version_id, feature_key, value"),
    supabase.from("subscriptions").select("plan_version_id"),
  ])

  if (plans.error || !plans.data) {
    return []
  }

  // The latest version is the live one; older versions are history, and a
  // subscription still pointing at one of those is counted against the plan.
  const latestByPlan = new Map<string, { id: string; version: number }>()

  for (const row of versions.data ?? []) {
    if (!latestByPlan.has(row.plan_id)) {
      latestByPlan.set(row.plan_id, { id: row.id, version: row.version })
    }
  }

  const versionIdsByPlan = new Map<string, Set<string>>()

  for (const row of versions.data ?? []) {
    const set = versionIdsByPlan.get(row.plan_id) ?? new Set<string>()
    set.add(row.id)
    versionIdsByPlan.set(row.plan_id, set)
  }

  return plans.data.map((plan) => {
    const latest = latestByPlan.get(plan.id) ?? null
    const allVersions = versionIdsByPlan.get(plan.id) ?? new Set<string>()

    return {
      id: plan.id,
      key: plan.key,
      name: plan.name,
      description: plan.description,
      sortOrder: plan.sort_order,
      lifecycle: plan.lifecycle,
      versionId: latest?.id ?? null,
      version: latest?.version ?? null,
      prices: (prices.data ?? [])
        .filter((row) => row.plan_version_id === latest?.id)
        .map((row) => ({
          currency: row.currency,
          interval: row.interval,
          amountMinor: row.amount_minor,
        })),
      entitlements: Object.fromEntries(
        (entitlements.data ?? [])
          .filter((row) => row.plan_version_id === latest?.id)
          .map((row) => [row.feature_key, row.value])
      ),
      // Counted across every version of the plan, because a subscriber on an
      // older version is still on this plan.
      subscribers: (subscriptions.data ?? []).filter((row) =>
        allVersions.has(row.plan_version_id)
      ).length,
    }
  })
}

export async function getAdminOverview(): Promise<AdminOverview> {
  const supabase = createServiceClient()
  // `count_withheld_orders` re-checks `is_platform_admin()`, which reads
  // `auth.uid()` - a service-role client has none, so it always raises 42501 and
  // the card read zero. The operator's own session satisfies the guard.
  const session = await createClient()

  const [workspaces, stores, subscriptions, withheld, orders] = await Promise.all([
    supabase.from("workspaces").select("id", { count: "exact", head: true }),
    supabase.from("stores").select("id", { count: "exact", head: true }),
    supabase.from("subscriptions").select("plan_versions(version, plans(key, name))"),
    session.rpc("count_withheld_orders"),
    supabase
      .from("orders")
      .select("id", { count: "exact", head: true })
      .gte("created_at", new Date(Date.now() - 30 * 24 * 3600_000).toISOString()),
  ])

  if (withheld.error) {
    console.error(
      "[admin] could not count withheld orders:",
      withheld.error.message
    )
  }

  const byPlan = new Map<string, { planKey: string; planName: string; workspaces: number }>()

  for (const row of subscriptions.data ?? []) {
    const version = Array.isArray(row.plan_versions) ? row.plan_versions[0] : row.plan_versions
    const plan = version
      ? Array.isArray(version.plans)
        ? version.plans[0]
        : version.plans
      : null

    if (!plan) {
      continue
    }

    const entry = byPlan.get(plan.key) ?? {
      planKey: plan.key,
      planName: plan.name,
      workspaces: 0,
    }

    entry.workspaces += 1
    byPlan.set(plan.key, entry)
  }

  return {
    workspaces: workspaces.count ?? 0,
    stores: stores.count ?? 0,
    subscriptionsByPlan: [...byPlan.values()].sort((a, b) =>
      a.planName.localeCompare(b.planName)
    ),
    withheldOrders: typeof withheld.data === "number" ? withheld.data : 0,
    ordersThisMonth: orders.count ?? 0,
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

/**
 * The catalogue, with whether each entry still exists in the compiled registry.
 *
 * `inRegistry` is the drift signal: a row whose key this build cannot resolve
 * came from a section that was removed from the code and is not offered to
 * anyone, but stays visible here so an operator can retire it deliberately
 * rather than discovering it by accident.
 */
export async function listMarketplaceCatalog(): Promise<AdminMarketplaceVariant[]> {
  const supabase = createServiceClient()

  const [items, variants, prices, installs, grants] = await Promise.all([
    supabase.from("marketplace_items").select("id, name, category"),
    supabase
      .from("marketplace_variants")
      .select("id, item_id, component, variant, version, registry_key, lifecycle"),
    supabase
      .from("marketplace_prices")
      .select("variant_id, entitlement_type, currency, amount_minor")
      .eq("active", true)
      .is("active_to", null)
      // Ordered so that if a variant somehow has more than one active price, the
      // one shown is stable rather than whichever row Postgres happened to return.
      .order("variant_id")
      .order("entitlement_type")
      .order("currency"),
    supabase
      .from("section_installations")
      .select("variant_id")
      .is("removed_at", null),
    supabase
      .from("workspace_library_items")
      .select("variant_id")
      .eq("status", "ACTIVE")
      .eq("source", "GRANT"),
  ])

  const itemById = new Map((items.data ?? []).map((item) => [item.id, item]))
  const priceByVariant = new Map<
    string,
    {
      variant_id: string
      entitlement_type: string
      currency: string
      amount_minor: number
    }
  >()

  // The first row per variant wins; the query ordered them, so which one that is
  // does not depend on the planner.
  for (const price of prices.data ?? []) {
    if (!priceByVariant.has(price.variant_id)) {
      priceByVariant.set(price.variant_id, price)
    }
  }
  const known = new Set(registryKeys())
  const installCounts = countBy(
    (installs.data ?? []).map((row) => row.variant_id)
  )
  const grantCounts = countBy((grants.data ?? []).map((row) => row.variant_id))

  return (variants.data ?? [])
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
        amountMinor: price?.amount_minor ?? 0,
        currency: price?.currency ?? "USD",
        inRegistry: known.has(registryKey),
        installations: installCounts.get(variant.id) ?? 0,
        grants: grantCounts.get(variant.id) ?? 0,
      }
    })
    .sort((a, b) => a.registryKey.localeCompare(b.registryKey))
}

/** Grants and purchases, so an operator can see and undo what they handed out. */
export async function listMarketplaceGrants(): Promise<AdminMarketplaceGrant[]> {
  const supabase = createServiceClient()

  const [library, workspaces, variants] = await Promise.all([
    supabase
      .from("workspace_library_items")
      .select("workspace_id, variant_id, source, reason, acquired_at")
      .eq("status", "ACTIVE")
      .in("source", ["GRANT", "PURCHASE"])
      .order("acquired_at", { ascending: false }),
    supabase.from("workspaces").select("id, name, slug"),
    supabase.from("marketplace_variants").select("id, registry_key"),
  ])

  const workspaceById = new Map(
    (workspaces.data ?? []).map((workspace) => [workspace.id, workspace])
  )
  const keyByVariant = new Map(
    (variants.data ?? []).map((variant) => [variant.id, variant.registry_key])
  )

  return (library.data ?? []).flatMap((row) => {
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
        acquiredAt: row.acquired_at,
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

/** Plan key and name for every plan version, joined in JS. */
async function loadPlanIndex(): Promise<{
  byVersion: Map<string, string>
  names: Map<string, string>
}> {
  const supabase = createServiceClient()

  const [versions, plans] = await Promise.all([
    supabase.from("plan_versions").select("id, plan_id"),
    supabase.from("plans").select("id, key, name"),
  ])

  const names = new Map((plans.data ?? []).map((plan) => [plan.id, plan.name]))

  return {
    byVersion: new Map(
      (versions.data ?? []).map((version) => [
        version.id,
        names.get(version.plan_id) ?? version.plan_id,
      ])
    ),
    names,
  }
}

/**
 * Workspaces, newest first, optionally filtered by a slug or name fragment.
 *
 * Counts are gathered for the page's rows only — a per-row count query would be
 * twenty-five round trips for one screen.
 */
export async function listWorkspaces(input: {
  query?: string
  offset?: number
}): Promise<{ workspaces: AdminWorkspaceRow[]; total: number }> {
  const supabase = createServiceClient()
  const offset = Math.max(0, input.offset ?? 0)
  const query = input.query?.trim() ?? ""

  const base = supabase
    .from("workspaces")
    .select("id, name, slug, status, suspended_reason, created_at", {
      count: "exact",
    })
    .order("created_at", { ascending: false })

  // One filtered, counted query. The previous two-lookup approach capped the id
  // list at 200 per column and then re-counted against that capped list, so a
  // search matching more rows silently under-reported the total and paging past
  // the retained ids returned nothing.
  const filtered =
    query.length > 0
      ? base.or(
          `slug.ilike.${escapeOrValue(query)},name.ilike.${escapeOrValue(query)}`
        )
      : base

  const { data, count } = await filtered.range(
    offset,
    offset + ADMIN_PAGE_SIZE - 1
  )

  const rows = data ?? []
  const ids = rows.map((row) => row.id)

  if (ids.length === 0) {
    return { workspaces: [], total: count ?? 0 }
  }

  const [memberships, stores, subscriptions, planIndex] = await Promise.all([
    supabase
      .from("workspace_memberships")
      .select("workspace_id")
      .in("workspace_id", ids),
    supabase.from("stores").select("workspace_id").in("workspace_id", ids),
    supabase
      .from("subscriptions")
      .select("workspace_id, plan_version_id")
      .in("workspace_id", ids),
    loadPlanIndex(),
  ])

  const countBy = (values: string[]) => {
    const counts = new Map<string, number>()

    for (const value of values) {
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }

    return counts
  }

  const memberCounts = countBy(
    (memberships.data ?? []).map((row) => row.workspace_id)
  )
  const storeCounts = countBy((stores.data ?? []).map((row) => row.workspace_id))

  const planByWorkspace = new Map<string, { key: string; name: string }>()

  for (const subscription of subscriptions.data ?? []) {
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
      createdAt: row.created_at,
    })),
    total: count ?? rows.length,
  }
}

/** Everything an operator needs about one workspace, in one call. */
export async function getWorkspaceDetail(
  workspaceId: string
): Promise<AdminWorkspaceDetail | null> {
  const supabase = createServiceClient()

  const [workspace, memberships, stores, subscriptions, grants, usage] =
    await Promise.all([
      supabase
        .from("workspaces")
        .select(
          "id, name, slug, status, suspended_reason, suspended_at, timezone, created_by, created_at"
        )
        .eq("id", workspaceId)
        .maybeSingle(),
      supabase
        .from("workspace_memberships")
        .select("user_id, role, status, profiles(email, full_name)")
        .eq("workspace_id", workspaceId),
      supabase
        .from("stores")
        .select("id, name, subdomain, status, created_at")
        .eq("workspace_id", workspaceId)
        .order("created_at"),
      supabase
        .from("subscriptions")
        .select("id, plan_version_id, status, current_period_end")
        .eq("workspace_id", workspaceId)
        .maybeSingle(),
      supabase
        .from("entitlement_grants")
        .select("id, feature_key, value, reason, ends_at, created_at")
        .eq("workspace_id", workspaceId)
        .is("revoked_at", null)
        .order("created_at", { ascending: false }),
      supabase
        .from("usage_counters")
        .select("resource_key, used, reserved, hard_limit, period_end")
        .eq("workspace_id", workspaceId)
        .gt("period_end", new Date().toISOString()),
    ])

  if (!workspace.data) {
    return null
  }

  // A store suspension targets the store id, not the workspace id, so filtering
  // on the workspace alone would hide it from this workspace's activity. The
  // store ids are only known after the read above, hence the second query.
  const storeIds = (stores.data ?? []).map((row) => row.id)

  const { data: auditRows } = await supabase
    .from("platform_audit_log")
    .select("id, action, actor_email, target_type, target_id, details, created_at")
    .in("target_id", [workspaceId, ...storeIds])
    .order("created_at", { ascending: false })
    .limit(20)

  let plan: AdminWorkspaceDetail["plan"] = null

  if (subscriptions.data) {
    const planIndex = await loadPlanIndex()
    const name = planIndex.byVersion.get(subscriptions.data.plan_version_id)

    plan = {
      id: subscriptions.data.id,
      key: name?.toUpperCase() ?? "UNKNOWN",
      name: name ?? "Unknown plan",
      status: subscriptions.data.status,
      currentPeriodEnd: subscriptions.data.current_period_end,
    }
  }

  return {
    workspace: {
      id: workspace.data.id,
      name: workspace.data.name,
      slug: workspace.data.slug,
      status: workspace.data.status,
      suspendedReason: workspace.data.suspended_reason,
      suspendedAt: workspace.data.suspended_at,
      timezone: workspace.data.timezone,
      createdBy: workspace.data.created_by,
      createdAt: workspace.data.created_at,
    },
    plan,
    members: (memberships.data ?? []).map((row) => {
      // PostgREST returns an embedded to-one relation as an object or a
      // single-element array depending on how it inferred the join.
      const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles

      return {
        userId: row.user_id,
        email: profile?.email ?? "unknown",
        fullName: profile?.full_name ?? null,
        role: row.role,
        status: row.status,
      }
    }),
    stores: (stores.data ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      subdomain: row.subdomain,
      status: row.status,
      createdAt: row.created_at,
    })),
    grants: (grants.data ?? []).map((row) => ({
      id: row.id,
      featureKey: row.feature_key,
      value: row.value,
      reason: row.reason,
      endsAt: row.ends_at,
      createdAt: row.created_at,
    })),
    usage: (usage.data ?? []).map((row) => ({
      resourceKey: row.resource_key,
      used: row.used,
      reserved: row.reserved,
      hardLimit: row.hard_limit,
    })),
    audit: (auditRows ?? []).map((row) => ({
      id: row.id,
      action: row.action,
      actorEmail: row.actor_email,
      targetType: row.target_type,
      targetId: row.target_id,
      details: (row.details ?? {}) as Record<string, unknown>,
      createdAt: row.created_at,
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

/**
 * Every store on the platform, newest first.
 *
 * Search is over the store's own name and subdomain — the two things an operator
 * has from a support ticket. The owning workspace is looked up for the returned
 * page only, so a list of twenty-five does not fan out per row.
 */
export async function listStores(input: {
  query?: string
  status?: string
  offset?: number
}): Promise<{ stores: AdminStoreRow[]; total: number }> {
  const supabase = createServiceClient()
  const offset = Math.max(0, input.offset ?? 0)
  const query = input.query?.trim() ?? ""
  const requested = input.status?.trim() ?? ""

  // A status that is not one of the enum values is ignored rather than passed
  // through, so a hand-edited query string cannot produce a PostgREST type error.
  const status: AdminStoreStatus | null = (
    ADMIN_STORE_STATUSES as readonly string[]
  ).includes(requested)
    ? (requested as AdminStoreStatus)
    : null

  let filtered = supabase
    .from("stores")
    .select("id, name, subdomain, status, workspace_id, created_at", {
      count: "exact",
    })
    .order("created_at", { ascending: false })

  if (status) {
    filtered = filtered.eq("status", status)
  }

  if (query.length > 0) {
    filtered = filtered.or(
      `name.ilike.${escapeOrValue(query)},subdomain.ilike.${escapeOrValue(query)}`
    )
  }

  const { data, count } = await filtered.range(
    offset,
    offset + ADMIN_PAGE_SIZE - 1
  )

  const rows = data ?? []
  const workspaceIds = [...new Set(rows.map((row) => row.workspace_id))]

  const { data: workspaces } =
    workspaceIds.length === 0
      ? { data: [] }
      : await supabase
          .from("workspaces")
          .select("id, name, slug")
          .in("id", workspaceIds)

  const workspaceById = new Map(
    (workspaces ?? []).map((workspace) => [workspace.id, workspace])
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
      createdAt: row.created_at,
    })),
    total: count ?? rows.length,
  }
}

/** One store: how it is addressed, whether it is live, and what it has been done to. */
export async function getStoreDetail(
  storeId: string
): Promise<AdminStoreDetail | null> {
  const supabase = createServiceClient()

  const { data: store } = await supabase
    .from("stores")
    .select(
      "id, name, subdomain, status, currency, locale, timezone, workspace_id, created_at"
    )
    .eq("id", storeId)
    .maybeSingle()

  if (!store) {
    return null
  }

  const [workspace, page, domains, audit] = await Promise.all([
    supabase
      .from("workspaces")
      .select("id, name, slug, status")
      .eq("id", store.workspace_id)
      .maybeSingle(),
    supabase
      .from("pages")
      .select("id, key, current_publication_id")
      .eq("store_id", storeId)
      .eq("key", "main")
      .maybeSingle(),
    supabase
      .from("domains")
      .select("id, hostname, type, status, is_canonical, verified_at, last_error")
      .eq("store_id", storeId)
      .order("is_canonical", { ascending: false })
      .order("hostname"),
    supabase
      .from("platform_audit_log")
      .select("id, action, actor_email, target_type, target_id, details, created_at")
      .eq("target_id", storeId)
      .order("created_at", { ascending: false })
      .limit(20),
  ])

  let publication: AdminStorePublication | null = null

  if (page.data?.current_publication_id) {
    const { data } = await supabase
      .from("publications")
      .select("id, kind, sequence, published_at, retired_at")
      .eq("id", page.data.current_publication_id)
      .maybeSingle()

    if (data) {
      publication = {
        id: data.id,
        kind: data.kind,
        sequence: data.sequence,
        publishedAt: data.published_at,
        retiredAt: data.retired_at,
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
      createdAt: store.created_at,
    },
    workspace: workspace.data
      ? {
          id: workspace.data.id,
          name: workspace.data.name,
          slug: workspace.data.slug,
          status: workspace.data.status,
        }
      : null,
    page: page.data ? { id: page.data.id, key: page.data.key } : null,
    publication,
    domains: (domains.data ?? []).map((row) => ({
      id: row.id,
      hostname: row.hostname,
      type: row.type,
      status: row.status,
      isCanonical: row.is_canonical,
      verifiedAt: row.verified_at,
      lastError: row.last_error,
    })),
    audit: (audit.data ?? []).map((row) => ({
      id: row.id,
      action: row.action,
      actorEmail: row.actor_email,
      targetType: row.target_type,
      targetId: row.target_id,
      details: (row.details ?? {}) as Record<string, unknown>,
      createdAt: row.created_at,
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

/**
 * Every hostname the platform knows, failures first.
 *
 * A hostname is the thing a shopper types and the thing a certificate is issued
 * for, so the interesting rows are the ones that are not `ACTIVE` — hence the
 * status ordering above, which surfaces FAILED and pending before the healthy
 * ones when no filter is chosen.
 */
export async function listDomains(input: {
  query?: string
  status?: string
  offset?: number
}): Promise<{ domains: AdminDomainRow[]; total: number }> {
  const supabase = createServiceClient()
  const offset = Math.max(0, input.offset ?? 0)
  const query = input.query?.trim() ?? ""
  const requested = input.status?.trim() ?? ""

  // A status that is not one of the enum values is ignored rather than passed
  // through, so a hand-edited query string cannot produce a PostgREST type error.
  const status: AdminDomainStatus | null = (
    ADMIN_DOMAIN_STATUSES as readonly string[]
  ).includes(requested)
    ? (requested as AdminDomainStatus)
    : null

  let filtered = supabase
    .from("domains")
    .select(
      "id, hostname, type, status, is_canonical, verified_at, last_checked_at, last_error, store_id",
      { count: "exact" }
    )
    // Ordered in SQL, not in JS: a re-sort after paging only orders the page you
    // are looking at. `id` breaks ties so paging is stable.
    .order("status")
    .order("hostname")
    .order("id")

  if (status) {
    filtered = filtered.eq("status", status)
  }

  if (query.length > 0) {
    filtered = filtered.ilike("hostname", `%${escapeLike(query)}%`)
  }

  const { data, count } = await filtered.range(
    offset,
    offset + ADMIN_PAGE_SIZE - 1
  )

  const rows = data ?? []
  const storeIds = [...new Set(rows.map((row) => row.store_id))]

  const { data: stores } =
    storeIds.length === 0
      ? { data: [] }
      : await supabase
          .from("stores")
          .select("id, name, workspace_id")
          .in("id", storeIds)

  const storeById = new Map((stores ?? []).map((store) => [store.id, store]))
  const workspaceIds = [...new Set((stores ?? []).map((store) => store.workspace_id))]

  const { data: workspaces } =
    workspaceIds.length === 0
      ? { data: [] }
      : await supabase
          .from("workspaces")
          .select("id, name")
          .in("id", workspaceIds)

  const workspaceById = new Map(
    (workspaces ?? []).map((workspace) => [workspace.id, workspace])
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
        verifiedAt: row.verified_at,
        lastCheckedAt: row.last_checked_at,
        lastError: row.last_error,
        storeId: row.store_id,
        storeName: store?.name ?? "Unknown store",
        workspaceName: store
          ? (workspaceById.get(store.workspace_id)?.name ?? "Unknown workspace")
          : "Unknown workspace",
      }
    }),
    total: count ?? rows.length,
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

export type AdminSubscriptionStatus = (typeof ADMIN_SUBSCRIPTION_STATUSES)[number]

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

/** The plan name behind a subscription row's plan version. */
function embeddedPlanName(value: unknown): string | null {
  const version = Array.isArray(value) ? value[0] : value
  if (!version || typeof version !== "object") return null
  const plan = (version as { plans?: unknown }).plans
  const planRow = Array.isArray(plan) ? plan[0] : plan
  if (!planRow || typeof planRow !== "object") return null
  const name = (planRow as { name?: unknown }).name
  return typeof name === "string" ? name : null
}

/** Whether the plan version behind a subscription carries a paid active price. */
function embeddedPlanIsPaid(value: unknown): boolean {
  const version = Array.isArray(value) ? value[0] : value
  if (!version || typeof version !== "object") return false

  const raw = (version as { plan_prices?: unknown }).plan_prices
  const rows = Array.isArray(raw) ? raw : raw ? [raw] : []

  return rows.some((row) => {
    if (!row || typeof row !== "object") return false
    const price = row as { active?: unknown; amount_minor?: unknown }
    return price.active === true && Number(price.amount_minor ?? 0) > 0
  })
}

function embeddedWorkspace(value: unknown): { name: string; slug: string } | null {
  const row = Array.isArray(value) ? value[0] : value
  if (!row || typeof row !== "object") return null
  const { name, slug } = row as { name?: unknown; slug?: unknown }
  if (typeof name !== "string" || typeof slug !== "string") return null
  return { name, slug }
}

/**
 * Subscriptions, soonest to lapse first.
 *
 * Ordering by `current_period_end` rather than recency is the point of the
 * screen: the row that needs attention is the one about to expire, not the one
 * created most recently.
 */
export async function listSubscriptions(input: {
  status?: string
  offset?: number
}): Promise<{ subscriptions: AdminSubscriptionRow[]; total: number }> {
  const supabase = createServiceClient()
  const offset = Math.max(0, input.offset ?? 0)
  const requested = input.status?.trim() ?? ""

  const status: AdminSubscriptionStatus | null = (
    ADMIN_SUBSCRIPTION_STATUSES as readonly string[]
  ).includes(requested)
    ? (requested as AdminSubscriptionStatus)
    : null

  let filtered = supabase
    .from("subscriptions")
    .select(
      "id, workspace_id, status, billing_interval, current_period_end, cancellation_effective_at, workspaces(name, slug), plan_versions(version, plans(name), plan_prices(amount_minor, active))",
      { count: "exact" }
    )
    .order("current_period_end", { ascending: true })
    // Tiebreaker so paging cannot repeat or skip rows that share a period end.
    .order("id")

  if (status) {
    filtered = filtered.eq("status", status)
  }

  const { data, count } = await filtered.range(
    offset,
    offset + ADMIN_PAGE_SIZE - 1
  )

  return {
    subscriptions: (data ?? []).flatMap((row) => {
      const workspace = embeddedWorkspace(row.workspaces)
      if (!workspace) return []

      return [
        {
          id: row.id,
          workspaceId: row.workspace_id,
          workspaceName: workspace.name,
          workspaceSlug: workspace.slug,
          planName: embeddedPlanName(row.plan_versions),
          isPaid: embeddedPlanIsPaid(row.plan_versions),
          status: row.status,
          billingInterval: row.billing_interval,
          currentPeriodEnd: row.current_period_end,
          cancelsAt: row.cancellation_effective_at,
        },
      ]
    }),
    total: count ?? (data ?? []).length,
  }
}

function toInvoice(row: {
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
  paid_source: string | null
  paid_reference: string | null
}): AdminInvoice {
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    currency: row.currency,
    totalMinor: row.total_minor,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    issuedAt: row.issued_at,
    dueAt: row.due_at,
    paidAt: row.paid_at,
    paidSource: row.paid_source,
    paidReference: row.paid_reference,
  }
}

/** Everything an operator needs to settle one subscription. */
export async function getSubscriptionDetail(
  subscriptionId: string
): Promise<AdminSubscriptionDetail | null> {
  const supabase = createServiceClient()

  const { data: subscription } = await supabase
    .from("subscriptions")
    .select(
      "id, workspace_id, status, billing_interval, current_period_end, cancellation_effective_at, workspaces(name, slug), plan_versions(version, plans(name), plan_prices(amount_minor, active))"
    )
    .eq("id", subscriptionId)
    .maybeSingle()

  if (!subscription) {
    return null
  }

  const workspace = embeddedWorkspace(subscription.workspaces)

  if (!workspace) {
    return null
  }

  const { data: invoiceRows } = await supabase
    .from("subscription_invoices")
    .select(
      "id, number, status, currency, total_minor, period_start, period_end, issued_at, due_at, paid_at, paid_source, paid_reference"
    )
    .eq("subscription_id", subscriptionId)
    .order("period_start", { ascending: false })

  // Payments belong to the subscription through its invoices. Querying by
  // workspace instead would drag in every other subscription's payments and each
  // marketplace purchase — and a row limit could then hide this one's own.
  const invoiceIds = (invoiceRows ?? []).map((invoice) => invoice.id)

  const paymentRows =
    invoiceIds.length === 0
      ? []
      : ((await supabase
          .from("platform_payment_attempts")
          .select(
            "id, context, workspace_id, provider_key, provider_reference, status, amount_minor, currency, invoice_id, completed_at, created_at"
          )
          .in("invoice_id", invoiceIds)
          .order("created_at", { ascending: false })).data ?? [])

  const invoiceNumberById = new Map(
    (invoiceRows ?? []).map((invoice) => [invoice.id, invoice.number])
  )

  return {
    subscription: {
      id: subscription.id,
      workspaceId: subscription.workspace_id,
      workspaceName: workspace.name,
      workspaceSlug: workspace.slug,
      planName: embeddedPlanName(subscription.plan_versions),
      isPaid: embeddedPlanIsPaid(subscription.plan_versions),
      status: subscription.status,
      billingInterval: subscription.billing_interval,
      currentPeriodEnd: subscription.current_period_end,
      cancelsAt: subscription.cancellation_effective_at,
    },
    invoices: (invoiceRows ?? []).map(toInvoice),
    payments: paymentRows.map((row) => ({
      id: row.id,
      context: row.context,
      workspaceId: row.workspace_id,
      workspaceName: workspace.name,
      providerKey: row.provider_key,
      providerReference: row.provider_reference,
      status: row.status,
      amountMinor: row.amount_minor,
      currency: row.currency,
      invoiceNumber: row.invoice_id
        ? (invoiceNumberById.get(row.invoice_id) ?? null)
        : null,
      completedAt: row.completed_at,
      createdAt: row.created_at,
    })),
  }
}

/** The platform payment ledger, newest first. */
export async function listPlatformPayments(input: {
  context?: string
  status?: string
  offset?: number
}): Promise<{ payments: AdminPlatformPayment[]; total: number }> {
  const supabase = createServiceClient()
  const offset = Math.max(0, input.offset ?? 0)
  const context =
    input.context === "PLATFORM_BILLING" || input.context === "MARKETPLACE"
      ? input.context
      : null
  const requested = input.status?.trim() ?? ""
  const status = (PLATFORM_PAYMENT_STATUSES as readonly string[]).includes(
    requested
  )
    ? (requested as (typeof PLATFORM_PAYMENT_STATUSES)[number])
    : null

  let filtered = supabase
    .from("platform_payment_attempts")
    .select(
      "id, context, workspace_id, provider_key, provider_reference, status, amount_minor, currency, invoice_id, completed_at, created_at, workspaces(name), subscription_invoices(number)",
      { count: "exact" }
    )
    .order("created_at", { ascending: false })

  if (context) {
    filtered = filtered.eq("context", context)
  }

  if (status) {
    filtered = filtered.eq("status", status)
  }

  const { data, count } = await filtered.range(
    offset,
    offset + ADMIN_PAGE_SIZE - 1
  )

  return {
    payments: (data ?? []).map((row) => ({
      id: row.id,
      context: row.context,
      workspaceId: row.workspace_id,
      workspaceName: embeddedWorkspace(row.workspaces)?.name ?? "Unknown workspace",
      providerKey: row.provider_key,
      providerReference: row.provider_reference,
      status: row.status,
      amountMinor: row.amount_minor,
      currency: row.currency,
      invoiceNumber:
        (Array.isArray(row.subscription_invoices)
          ? row.subscription_invoices[0]
          : row.subscription_invoices
        )?.number ?? null,
      completedAt: row.completed_at,
      createdAt: row.created_at,
    })),
    total: count ?? (data ?? []).length,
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
  schemaVersion: number
  region: string | null
  lastMigratedAt: string | null
  lastVerifiedAt: string | null
  lastHealthAt: string | null
  lastError: string | null
  openOperations: number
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
}

// The connection reference and runtime role are deliberately never selected:
// requirement 19.5 keeps tenant credentials out of anything a browser renders.
const TENANT_COLUMNS =
  "workspace_id, storage_mode, provisioning_status, schema_version, region, last_migrated_at, last_verified_at, last_health_at, last_error, workspaces(name, slug)"

function tenantPriority(status: string): number {
  const index = (ADMIN_PROVISIONING_STATES as readonly string[]).indexOf(status)
  return index === -1 ? 99 : index
}

function toTenantRow(
  row: {
    workspace_id: string
    storage_mode: string
    provisioning_status: string
    schema_version: number
    region: string | null
    last_migrated_at: string | null
    last_verified_at: string | null
    last_health_at: string | null
    last_error: string | null
    workspaces: unknown
  },
  openOperations: number
): AdminTenantRow {
  const workspace = embeddedWorkspace(row.workspaces)

  return {
    workspaceId: row.workspace_id,
    workspaceName: workspace?.name ?? "Unknown workspace",
    workspaceSlug: workspace?.slug ?? "",
    storageMode: row.storage_mode,
    provisioningStatus: row.provisioning_status,
    schemaVersion: row.schema_version,
    region: row.region,
    lastMigratedAt: row.last_migrated_at,
    lastVerifiedAt: row.last_verified_at,
    lastHealthAt: row.last_health_at,
    lastError: row.last_error,
    openOperations,
  }
}

/** The tenant registry, failures first. */
export async function listTenants(input: {
  mode?: string
  offset?: number
}): Promise<{ tenants: AdminTenantRow[]; total: number }> {
  const supabase = createServiceClient()
  const offset = Math.max(0, input.offset ?? 0)

  const mode = (ADMIN_STORAGE_MODES as readonly string[]).includes(
    input.mode ?? ""
  )
    ? (input.mode as (typeof ADMIN_STORAGE_MODES)[number])
    : null

  let filtered = supabase
    .from("tenant_databases")
    .select(TENANT_COLUMNS, { count: "exact" })

  if (mode) {
    filtered = filtered.eq("storage_mode", mode)
  }

  const { data, count } = await filtered.range(
    offset,
    offset + ADMIN_PAGE_SIZE - 1
  )

  const rows = data ?? []
  const workspaceIds = rows.map((row) => row.workspace_id)

  const { data: operations } =
    workspaceIds.length === 0
      ? { data: [] }
      : await supabase
          .from("tenant_operations")
          .select("workspace_id, state")
          .in("workspace_id", workspaceIds)
          .in("state", ["REQUESTED", "PROVISIONING", "MIGRATING"])

  const openCounts = new Map<string, number>()
  for (const operation of operations ?? []) {
    openCounts.set(
      operation.workspace_id,
      (openCounts.get(operation.workspace_id) ?? 0) + 1
    )
  }

  const tenants = rows
    .map((row) => toTenantRow(row, openCounts.get(row.workspace_id) ?? 0))
    .sort(
      (a, b) =>
        tenantPriority(a.provisioningStatus) -
        tenantPriority(b.provisioningStatus)
    )

  return { tenants, total: count ?? rows.length }
}

/** One tenant's registry row and its operation history. */
export async function getTenantDetail(
  workspaceId: string
): Promise<AdminTenantDetail | null> {
  const supabase = createServiceClient()

  const [tenant, operations, openOperationCount] = await Promise.all([
    supabase
      .from("tenant_databases")
      .select(TENANT_COLUMNS)
      .eq("workspace_id", workspaceId)
      .maybeSingle(),
    supabase
      .from("tenant_operations")
      .select(
        "id, kind, state, target_mode, target_schema_version, step, attempts, progress, error_code, error_detail, reason, requested_at, completed_at, profiles(email)"
      )
      .eq("workspace_id", workspaceId)
      .order("requested_at", { ascending: false })
      .limit(50),
    // Counted directly, not from the 50-row history window: an open operation
    // older than that window would otherwise read as zero.
    supabase
      .from("tenant_operations")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .in("state", ["REQUESTED", "PROVISIONING", "MIGRATING"]),
  ])

  if (!tenant.data) {
    return null
  }

  const openOperations = openOperationCount.count ?? 0

  return {
    tenant: toTenantRow(tenant.data, openOperations),
    operations: (operations.data ?? []).map((row) => {
      const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles

      return {
        id: row.id,
        kind: row.kind,
        state: row.state,
        targetMode: row.target_mode,
        targetSchemaVersion: row.target_schema_version,
        step: row.step,
        attempts: row.attempts,
        progress: row.progress,
        errorCode: row.error_code,
        errorDetail: row.error_detail,
        reason: row.reason,
        requestedBy: profile?.email ?? null,
        requestedAt: row.requested_at,
        completedAt: row.completed_at,
      }
    }),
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

export async function listProfiles(input: {
  query?: string
  offset?: number
}): Promise<{ profiles: AdminProfileRow[]; total: number }> {
  const supabase = createServiceClient()
  const offset = Math.max(0, input.offset ?? 0)
  const query = input.query?.trim() ?? ""

  const base = supabase
    .from("profiles")
    .select("id, email, full_name, status, suspended_reason, created_at", {
      count: "exact",
    })
    .order("created_at", { ascending: false })

  const { data, count } =
    query.length > 0
      ? await base
          .ilike("email", `%${escapeLike(query)}%`)
          .range(offset, offset + ADMIN_PAGE_SIZE - 1)
      : await base.range(offset, offset + ADMIN_PAGE_SIZE - 1)

  const rows = data ?? []
  const ids = rows.map((row) => row.id)

  if (ids.length === 0) {
    return { profiles: [], total: count ?? 0 }
  }

  const { data: memberships } = await supabase
    .from("workspace_memberships")
    .select("user_id")
    .in("user_id", ids)

  const counts = new Map<string, number>()

  for (const row of memberships ?? []) {
    counts.set(row.user_id, (counts.get(row.user_id) ?? 0) + 1)
  }

  return {
    profiles: rows.map((row) => ({
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      status: row.status,
      suspendedReason: row.suspended_reason,
      workspaces: counts.get(row.id) ?? 0,
      createdAt: row.created_at,
    })),
    total: count ?? rows.length,
  }
}

export async function getProfileDetail(
  userId: string
): Promise<AdminProfileDetail | null> {
  const supabase = createServiceClient()

  const [profile, memberships, platformAdmin, audit] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, full_name, status, suspended_reason, suspended_at, created_at")
      .eq("id", userId)
      .maybeSingle(),
    supabase
      .from("workspace_memberships")
      .select("workspace_id, role, status, workspaces(name, slug)")
      .eq("user_id", userId),
    supabase
      .from("platform_admins")
      .select("user_id")
      .eq("user_id", userId)
      .is("revoked_at", null)
      .maybeSingle(),
    supabase
      .from("platform_audit_log")
      .select("id, action, actor_email, target_type, target_id, details, created_at")
      .eq("target_id", userId)
      .order("created_at", { ascending: false })
      .limit(20),
  ])

  if (!profile.data) {
    return null
  }

  return {
    profile: {
      id: profile.data.id,
      email: profile.data.email,
      fullName: profile.data.full_name,
      status: profile.data.status,
      suspendedReason: profile.data.suspended_reason,
      suspendedAt: profile.data.suspended_at,
      createdAt: profile.data.created_at,
    },
    memberships: (memberships.data ?? []).map((row) => {
      const workspace = Array.isArray(row.workspaces)
        ? row.workspaces[0]
        : row.workspaces

      return {
        workspaceId: row.workspace_id,
        workspaceName: workspace?.name ?? "Unknown workspace",
        workspaceSlug: workspace?.slug ?? "",
        role: row.role,
        status: row.status,
      }
    }),
    isPlatformAdmin: Boolean(platformAdmin.data),
    audit: (audit.data ?? []).map((row) => ({
      id: row.id,
      action: row.action,
      actorEmail: row.actor_email,
      targetType: row.target_type,
      targetId: row.target_id,
      details: (row.details ?? {}) as Record<string, unknown>,
      createdAt: row.created_at,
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

/**
 * Outbox events, optionally narrowed to the ones that need attention.
 *
 * The payload is deliberately not selected: it carries order and customer data,
 * and a triage list needs the topic and the error, not the contents.
 */
export async function listOutboxEvents(input: {
  status?: "ALL" | "ATTENTION" | "FAILED" | "DEAD_LETTER" | "DELIVERED" | "PENDING"
  offset?: number
}): Promise<{ events: AdminOutboxEvent[]; total: number }> {
  const supabase = createServiceClient()
  const offset = Math.max(0, input.offset ?? 0)
  // `ATTENTION` is the default the page wants; `ALL` is a deliberate request for
  // everything, and must not collapse back to the default here.
  const status = input.status ?? "ATTENTION"

  const base = supabase
    .from("tenant_outbox_events")
    .select(
      "id, topic, workspace_id, store_id, status, attempts, last_error, available_at, created_at, delivered_at",
      { count: "exact" }
    )
    .order("created_at", { ascending: false })

  const filtered =
    status === "ALL"
      ? base
      : status === "ATTENTION"
        ? base.in("status", ["FAILED", "DEAD_LETTER"])
        : base.eq("status", status)

  const { data, count } = await filtered.range(
    offset,
    offset + ADMIN_PAGE_SIZE - 1
  )

  const rows = data ?? []
  const workspaceIds = [...new Set(rows.map((row) => row.workspace_id))]

  const { data: workspaces } =
    workspaceIds.length === 0
      ? { data: [] }
      : await supabase.from("workspaces").select("id, name").in("id", workspaceIds)

  const nameById = new Map((workspaces ?? []).map((row) => [row.id, row.name]))

  return {
    events: rows.map((row) => ({
      id: row.id,
      topic: row.topic,
      workspaceId: row.workspace_id,
      workspaceName: nameById.get(row.workspace_id) ?? "Unknown workspace",
      storeId: row.store_id,
      status: row.status,
      attempts: row.attempts,
      lastError: row.last_error,
      availableAt: row.available_at,
      createdAt: row.created_at,
      deliveredAt: row.delivered_at,
    })),
    total: count ?? rows.length,
  }
}

/** Counts for the jobs header: the outbox plus the two silent operator queues. */
export async function getJobsSummary(): Promise<JobsSummary> {
  const supabase = createServiceClient()

  const countStatus = async (
    status: "PENDING" | "FAILED" | "DELIVERED" | "DEAD_LETTER"
  ) => {
    const { count } = await supabase
      .from("tenant_outbox_events")
      .select("id", { count: "exact", head: true })
      .eq("status", status)

    return count ?? 0
  }

  const [
    pending,
    failed,
    deadLetter,
    delivered,
    paymentEvents,
    provisioningDatabases,
    provisioningOperations,
  ] = await Promise.all([
    countStatus("PENDING"),
    countStatus("FAILED"),
    countStatus("DEAD_LETTER"),
    countStatus("DELIVERED"),
    supabase
      .from("payment_events")
      .select("id", { count: "exact", head: true })
      .is("processed_at", null),
    // Two failure sources: a registry row marked FAILED, and a queued tenant
    // operation that stopped. Both are unwritten until a provisioning worker
    // exists, so this card reads zero until then — it is not a health signal yet.
    supabase
      .from("tenant_databases")
      .select("workspace_id", { count: "exact", head: true })
      .eq("provisioning_status", "FAILED"),
    supabase
      .from("tenant_operations")
      .select("id", { count: "exact", head: true })
      .eq("state", "FAILED"),
  ])

  return {
    pending,
    failed,
    deadLetter,
    delivered,
    unprocessedPaymentEvents: paymentEvents.count ?? 0,
    failedProvisioning:
      (provisioningDatabases.count ?? 0) + (provisioningOperations.count ?? 0),
  }
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

/**
 * The audit log, newest first.
 *
 * `action` is a prefix match so `marketplace.` finds everything the marketplace
 * administration did. The metacharacters are escaped: an operator typing `%`
 * should search for a percent sign, not select the whole table.
 */
export async function listAuditLog(input: {
  action?: string
  offset?: number
}): Promise<{ entries: AdminAuditEntry[]; total: number }> {
  const supabase = createServiceClient()
  const offset = Math.max(0, input.offset ?? 0)
  const action = input.action?.trim() ?? ""

  const base = supabase
    .from("platform_audit_log")
    .select(
      "id, action, actor_email, target_type, target_id, details, created_at",
      { count: "exact" }
    )
    .order("created_at", { ascending: false })

  // `ilike`, not `like`: actions are written lowercase, and a case-sensitive
  // prefix match makes "Workspace." look like "no such action".
  const { data, count } =
    action.length > 0
      ? await base
          .ilike("action", `${escapeLike(action)}%`)
          .range(offset, offset + ADMIN_PAGE_SIZE - 1)
      : await base.range(offset, offset + ADMIN_PAGE_SIZE - 1)

  return {
    entries: (data ?? []).map((row) => ({
      id: row.id,
      action: row.action,
      actorEmail: row.actor_email,
      targetType: row.target_type,
      targetId: row.target_id,
      details: (row.details ?? {}) as Record<string, unknown>,
      createdAt: row.created_at,
    })),
    total: count ?? (data ?? []).length,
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

/**
 * How stale the projections are.
 *
 * Read alongside every report so a number is never presented as current without
 * saying when it was last computed. Reporting is eventually consistent by
 * design; the failure this prevents is somebody deciding something from a figure
 * whose age nobody mentioned.
 */
export async function getReportingFreshness(): Promise<ReportFreshness[]> {
  const supabase = createServiceClient()

  const { data, error } = await supabase.rpc("get_reporting_freshness")

  if (error || !data) {
    return []
  }

  return data.map((row) => ({
    name: row.name,
    lastDay: row.last_day,
    lastRunAt: row.last_run_at,
    note: row.note,
  }))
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
  daily: { day: string; succeeded: number; failed: number; amountByCurrency: Record<string, number> }[]
  counts: {
    activeWorkspaces: number
    publishedStores: number
    paidOrders: number
  }
  freshness: ReportFreshness[]
}

function numberMap(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null) {
    return {}
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([key, amount]) => [key, Number(amount)] as const)
      .filter(([, amount]) => Number.isFinite(amount))
  )
}

/**
 * The platform's own numbers.
 *
 * Built from `report_payment_provider_daily` rather than from `report_workspace_daily`:
 * a report that fanned out across every workspace's row would have to be paged,
 * and a page that quietly stopped at the first thousand rows would understate
 * revenue. The provider projection is already one row per provider per day, so
 * the whole platform is a few hundred rows whatever the tenant count.
 *
 * Returns a result rather than zeroes, for the same reason the merchant report
 * does: an unreadable figure and a real one must not look alike.
 */
export async function getPlatformReport(
  days = 30
): Promise<{ ok: true; data: PlatformReport } | { ok: false; error: string }> {
  const { from, to } = analyticsWindow(days)
  const supabase = createServiceClient()

  const [providerRows, workspaceCount, storeCount, paidOrderCount, freshness] =
    await Promise.all([
      supabase
        .from("report_payment_provider_daily")
        .select(
          "provider_key, day, attempts, succeeded, failed, expired, amount_by_currency"
        )
        .gte("day", from)
        .lte("day", to)
        .order("day", { ascending: true }),
      supabase
        .from("workspaces")
        .select("id", { count: "exact", head: true })
        .eq("status", "ACTIVE"),
      supabase
        .from("stores")
        .select("id", { count: "exact", head: true })
        .eq("status", "PUBLISHED"),
      supabase
        .from("orders")
        .select("id", { count: "exact", head: true })
        .not("paid_at", "is", null)
        .gte("paid_at", `${from}T00:00:00Z`),
      getReportingFreshness(),
    ])

  if (providerRows.error) {
    return { ok: false, error: providerRows.error.message }
  }

  const rows = providerRows.data ?? []

  const byProvider = new Map<string, ReportProviderRow>()
  const byDay = new Map<
    string,
    { day: string; succeeded: number; failed: number; amountByCurrency: Record<string, number> }
  >()

  for (const row of rows) {
    const provider = byProvider.get(row.provider_key) ?? {
      providerKey: row.provider_key,
      attempts: 0,
      succeeded: 0,
      failed: 0,
      expired: 0,
      amountByCurrency: {},
    }

    provider.attempts += row.attempts
    provider.succeeded += row.succeeded
    provider.failed += row.failed
    provider.expired += row.expired

    for (const [currency, amount] of Object.entries(
      numberMap(row.amount_by_currency)
    )) {
      provider.amountByCurrency[currency] =
        (provider.amountByCurrency[currency] ?? 0) + amount
    }

    byProvider.set(row.provider_key, provider)

    const day = byDay.get(row.day) ?? {
      day: row.day,
      succeeded: 0,
      failed: 0,
      amountByCurrency: {},
    }

    day.succeeded += row.succeeded
    day.failed += row.failed

    for (const [currency, amount] of Object.entries(
      numberMap(row.amount_by_currency)
    )) {
      day.amountByCurrency[currency] = (day.amountByCurrency[currency] ?? 0) + amount
    }

    byDay.set(row.day, day)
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
        activeWorkspaces: workspaceCount.count ?? 0,
        publishedStores: storeCount.count ?? 0,
        paidOrders: paidOrderCount.count ?? 0,
      },
      freshness,
    },
  }
}
