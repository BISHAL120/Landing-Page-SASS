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
 *
 * Nothing here names a currency. The active price rows do, and the migration
 * that moved the catalogue to BDT left exactly one currency active, so the figure
 * a card shows is the figure the invoicer will charge.
 */

export type PublicPlan = {
  key: string
  name: string
  description: string
  /** The currency every amount below is in. */
  currency: string
  /** Minor units per month. */
  monthlyMinor: number
  /** Minor units for a year, when the plan is sold that way. */
  yearlyMinor: number | null
  /** Whether the card is presented as the recommended one. */
  highlighted: boolean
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

/**
 * Units that need a singular noun in front of a 1.
 *
 * The stored units are plural ("stores", "orders"), so a limit of one read as
 * "1 stores". Mapped rather than pluralised by rule because a rule would turn an
 * operator's "people" into "peopl"; the fallback below only strips a trailing
 * "s", which is right for every unit seeded today.
 */
const SINGULAR_UNITS: Record<string, string> = {
  stores: "store",
  orders: "order",
  products: "product",
  members: "member",
  sections: "section",
}

function noun(unit: string, value: number | null): string {
  if (value !== 1) {
    return unit
  }

  return SINGULAR_UNITS[unit] ?? unit.replace(/s$/, "")
}

/** A feature with no ceiling needs a noun, and the unit is the better one. */
function describeLimit(
  feature: { name: string; unit: string | null },
  value: unknown
): string | null {
  const unit = feature.unit ?? feature.name.toLowerCase()

  if (value === null) {
    // "Unlimited bytes" is a size, not a count.
    return feature.unit === "bytes" ? "Unlimited storage" : `Unlimited ${unit}`
  }

  if (typeof value !== "number") {
    return null
  }

  if (feature.unit === "bytes") {
    return `${formatBytes(value)} storage`
  }

  return `${formatNumber(value)} ${noun(unit, value)}`
}

export async function listPublicPlans(): Promise<PublicPlan[]> {
  const supabase = createPublicClient()

  const { data: plans, error } = await supabase
    .from("plans")
    .select("id, key, name, description, sort_order, plan_versions(id, version, lifecycle)")
    .eq("lifecycle", "PUBLISHED")
    .order("sort_order")

  if (error) {
    // Logged rather than silently rendered as an empty section: a failed read
    // and a catalogue with no published plans look identical on the page, and
    // only one of them is somebody's problem to fix.
    console.error("[plans] could not read the public catalogue:", error.message)
    return []
  }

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

  // The currency the catalogue is actually priced in, taken from the rows
  // themselves. Naming one here would let the page advertise a currency the
  // invoicer is not using.
  const currency =
    (prices.data ?? []).find((price) => price.interval === "MONTHLY")?.currency ??
    (prices.data ?? []).find((price) => price.interval === "YEARLY")?.currency ??
    ""

  return latest.map(({ plan, versionId }) => {
    const copy = PLAN_COPY[plan.key] ?? {}

    const priceFor = (interval: "MONTHLY" | "YEARLY") =>
      (prices.data ?? []).find(
        (price) =>
          price.plan_version_id === versionId &&
          price.interval === interval &&
          price.currency === currency
      )

    const monthly = priceFor("MONTHLY")
    const yearly = priceFor("YEARLY")

    const highlights: string[] = []

    // Driven by the ordered feature list rather than by the entitlement rows,
    // so the order is the same on every render and on every plan card.
    for (const feature of features.data ?? []) {
      const row = (entitlements.data ?? []).find(
        (entitlement) =>
          entitlement.plan_version_id === versionId &&
          entitlement.feature_key === feature.key
      )

      if (!row) {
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
      currency,
      monthlyMinor: monthly?.amount_minor ?? 0,
      yearlyMinor: yearly?.amount_minor ?? null,
      highlighted: copy.highlighted === true,
      highlights: [...highlights, ...(copy.extra ?? [])],
    }
  })
}

/** Feature definitions are unused elsewhere; exported for the pricing tests. */
export { describeLimit as describePlanLimit }
