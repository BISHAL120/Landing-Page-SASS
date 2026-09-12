import { createServiceClient } from "@/lib/supabase/service"

/**
 * Admin reads.
 *
 * Deliberately the service client. The panel looks across every workspace, and the
 * RLS on `subscriptions` scopes reads to workspaces the caller belongs to - an
 * operator is a member of none of them. The authorization is `requirePlatformAdmin`
 * in the caller, and every function here is server-only.
 */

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

  const [workspaces, stores, subscriptions, withheld, orders] = await Promise.all([
    supabase.from("workspaces").select("id", { count: "exact", head: true }),
    supabase.from("stores").select("id", { count: "exact", head: true }),
    supabase.from("subscriptions").select("plan_versions(version, plans(key, name))"),
    supabase.rpc("count_withheld_orders"),
    supabase
      .from("orders")
      .select("id", { count: "exact", head: true })
      .gte("created_at", new Date(Date.now() - 30 * 24 * 3600_000).toISOString()),
  ])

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
