import { formatBytes, formatNumber } from "@/lib/format"
import { createPublicClient } from "@/lib/supabase/public"

/**
 * The plans visitors see on the pricing page.
 *
 * Read through the anonymous client, which RLS already permits: plans,
 * versions, prices, features and entitlements are all public catalogue data. No
 * session, no service role, and safe to cache.
 *
 * The substance - prices, limits, which features are included - comes from the
 * database so that editing a plan in the operator panel changes what is
 * advertised. The *voice* does not: taglines and the "most popular" flag are
 * marketing decisions, and they live in `PLAN_COPY` below rather than in a table
 * an operator would have to be taught to edit.
 */

export type PublicPlan = {
  key: string
  name: string
  description: string
  /** Minor units per month. */
  monthlyMinor: number
  /** Minor units per year, when the plan is sold that way. */
  yearlyMinor: number | null
  highlights: string[]
}

/** Marketing furniture, keyed by the plan's own key so it survives a rename. */
const PLAN_COPY: Record<string, { tagline?: string; extra?: string[]; highlighted?: boolean }> = {
  FREE: { tagline: "Perfect for trying out your idea." },
  STANDARD: {
    tagline: "Everything you need to grow.",
    extra: ["Remove Bikry branding"],
    highlighted: true,
  },
  PREMIUM: {
    tagline: "Scale your store with advanced tools.",
    extra: ["Everything in Standard"],
  },
}

/** A feature with no ceiling needs a noun, and the unit is the better one. */
function describeLimit(
  feature: { name: string; unit: string | null },
  value: unknown
): string | null {
  if (value === null) {
    return `Unlimited ${(feature.unit ?? feature.name).toLowerCase()}`
  }

  if (typeof value !== "number") {
    return null
  }

  if (feature.unit === "bytes") {
    return `${formatBytes(value)} storage`
  }

  return `${formatNumber(value)} ${feature.unit ?? feature.name.toLowerCase()}`
}

export async function listPublicPlans(): Promise<PublicPlan[]> {
  const supabase = createPublicClient()

  const { data: plans } = await supabase
    .from("plans")
    .select("id, key, name, description, sort_order, plan_versions(id, version, lifecycle)")
    .eq("lifecycle", "PUBLISHED")
    .order("sort_order")

  if (!plans || plans.length === 0) {
    // Better an empty section than a page advertising prices nobody can be
    // charged: a visitor who sees no plans asks, and that is the right outcome.
    return []
  }

  // The newest published version of each plan is the one being sold.
  const latest = plans.map((plan) => {
    const versions = [...(plan.plan_versions ?? [])]
      .filter((version) => version.lifecycle === "PUBLISHED")
      .sort((a, b) => b.version - a.version)

    return { plan, versionId: versions[0]?.id ?? null }
  })

  const versionIds = latest
    .map((entry) => entry.versionId)
    .filter((id): id is string => id !== null)

  const [prices, entitlements, features] = await Promise.all([
    supabase
      .from("plan_prices")
      .select("plan_version_id, currency, interval, amount_minor")
      .eq("active", true)
      .in("plan_version_id", versionIds),
    supabase
      .from("plan_entitlements")
      .select("plan_version_id, feature_key, value")
      .in("plan_version_id", versionIds),
    supabase
      .from("feature_definitions")
      // No sort_order on this table: limits before features is the order that
      // reads best on a pricing card, and the key keeps it stable within each.
      .select("key, name, unit, is_metered, value_type")
      .order("is_metered", { ascending: false })
      .order("key"),
  ])

  const featureByKey = new Map(
    (features.data ?? []).map((feature) => [feature.key, feature])
  )

  return latest.map(({ plan, versionId }) => {
    const copy = PLAN_COPY[plan.key] ?? {}

    const monthly = (prices.data ?? []).find(
      (price) =>
        price.plan_version_id === versionId &&
        price.interval === "MONTHLY" &&
        price.currency === "USD"
    )

    const yearly = (prices.data ?? []).find(
      (price) =>
        price.plan_version_id === versionId &&
        price.interval === "YEARLY" &&
        price.currency === "USD"
    )

    const highlights: string[] = []

    for (const row of entitlements.data ?? []) {
      if (row.plan_version_id !== versionId) {
        continue
      }

      const feature = featureByKey.get(row.feature_key)

      if (!feature) {
        continue
      }

      if (feature.is_metered) {
        // `sections.plan_included` is real but means nothing to a shopper.
        if (feature.key === "sections.plan_included") {
          continue
        }

        const line = describeLimit(feature, row.value)

        if (line) {
          highlights.push(line)
        }

        continue
      }

      // A boolean is included when it is true, and absent when it is not.
      if (feature.value_type === "BOOLEAN" && row.value === true) {
        highlights.push(feature.name)
      }
    }

    return {
      key: plan.key,
      name: plan.name,
      description: copy.tagline ?? plan.description ?? "",
      monthlyMinor: monthly?.amount_minor ?? 0,
      yearlyMinor: yearly?.amount_minor ?? null,
      highlights: [...highlights, ...(copy.extra ?? [])],
    }
  })
}
