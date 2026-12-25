import { formatBytes, formatNumber } from "@/lib/format"
import { query, type QueryClient } from "@/lib/db/query"

/**
 * The plans visitors see on the pricing page.
 *
 * Query helpers take a client so they can run inside a public-actor
 * transaction; the pure builder keeps the card logic testable without a
 * database. The substance - prices, limits, which features are included - comes
 * from the database so that editing a plan in the operator panel changes what is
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

export type PlanCatalogueRow = {
  id: string
  key: string
  name: string
  description: string | null
  sort_order: number
}

export type PlanVersionRow = {
  id: string
  plan_id: string
  version: number
  lifecycle: string
}

export type PlanPriceRow = {
  plan_version_id: string
  currency: string
  interval: "MONTHLY" | "YEARLY"
  amount_minor: number
}

export type PlanEntitlementRow = {
  plan_version_id: string
  feature_key: string
  value: unknown
}

export type FeatureDefinitionRow = {
  key: string
  name: string
  unit: string | null
  is_metered: boolean
  value_type: string
}

/** Marketing furniture, keyed by the plan's own key so it survives a rename. */
const PLAN_COPY: Record<
  string,
  { tagline?: string; extra?: string[]; highlighted?: boolean }
> = {
  FREE: { tagline: "Perfect for trying out your idea." },
  STANDARD: {
    tagline: "Everything you need to grow.",
    extra: ["Remove Bikry branding"],
    highlighted: true,
  },
  PREMIUM: {
    tagline: "Scale your store with advanced tools.",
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
export function describePlanLimit(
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

export async function queryPublishedPlans(
  client: QueryClient
): Promise<PlanCatalogueRow[]> {
  return query<PlanCatalogueRow>(
    client,
    `select id, key, name, description, sort_order
     from public.plans
     where lifecycle = 'PUBLISHED'
     order by sort_order asc, id asc`
  )
}

export async function queryPublishedVersions(
  client: QueryClient,
  planIds: readonly string[]
): Promise<PlanVersionRow[]> {
  if (planIds.length === 0) {
    return []
  }

  return query<PlanVersionRow>(
    client,
    `select id, plan_id, version, lifecycle
     from public.plan_versions
     where plan_id = any($1::uuid[]) and lifecycle = 'PUBLISHED'`,
    [planIds]
  )
}

export async function queryActivePrices(
  client: QueryClient,
  versionIds: readonly string[]
): Promise<PlanPriceRow[]> {
  if (versionIds.length === 0) {
    return []
  }

  return query<PlanPriceRow>(
    client,
    `select plan_version_id, currency, interval, amount_minor
     from public.plan_prices
     where active = true and plan_version_id = any($1::uuid[])`,
    [versionIds]
  )
}

export async function queryPlanEntitlements(
  client: QueryClient,
  versionIds: readonly string[]
): Promise<PlanEntitlementRow[]> {
  if (versionIds.length === 0) {
    return []
  }

  return query<PlanEntitlementRow>(
    client,
    `select plan_version_id, feature_key, value
     from public.plan_entitlements
     where plan_version_id = any($1::uuid[])`,
    [versionIds]
  )
}

export async function queryFeatureDefinitions(
  client: QueryClient
): Promise<FeatureDefinitionRow[]> {
  return query<FeatureDefinitionRow>(
    client,
    `select key, name, unit, is_metered, value_type
     from public.feature_definitions
     order by is_metered desc, key asc`
  )
}

export function selectLatestVersions(
  plans: readonly PlanCatalogueRow[],
  versions: readonly PlanVersionRow[]
): Array<{ plan: PlanCatalogueRow; versionId: string | null }> {
  return plans.map((plan) => {
    const published = [...versions]
      .filter(
        (version) =>
          version.plan_id === plan.id && version.lifecycle === "PUBLISHED"
      )
      .sort((a, b) => b.version - a.version)

    return { plan, versionId: published[0]?.id ?? null }
  })
}

export function buildPublicPlans(input: {
  plans: readonly PlanCatalogueRow[]
  versions: readonly PlanVersionRow[]
  prices: readonly PlanPriceRow[]
  entitlements: readonly PlanEntitlementRow[]
  features: readonly FeatureDefinitionRow[]
}): PublicPlan[] {
  const { plans, versions, prices, entitlements, features } = input

  if (plans.length === 0) {
    return []
  }

  // The newest published version of each plan is the one being sold.
  const latest = selectLatestVersions(plans, versions)

  // The currency the catalogue is actually priced in, taken from the rows
  // themselves. Naming one here would let the page advertise a currency the
  // invoicer is not using.
  const currency =
    prices.find((price) => price.interval === "MONTHLY")?.currency ??
    prices.find((price) => price.interval === "YEARLY")?.currency ??
    ""

  return latest.map(({ plan, versionId }) => {
    const copy = PLAN_COPY[plan.key] ?? {}

    const priceFor = (interval: "MONTHLY" | "YEARLY") =>
      prices.find(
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
    for (const feature of features) {
      const row = entitlements.find(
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

        const line = describePlanLimit(feature, row.value)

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

/**
 * Runs the catalogue queries sequentially on one client. Used by tests and the
 * PGlite integration check; production obtains separate public transactions.
 */
export async function listPublicPlansFromClient(
  client: QueryClient
): Promise<PublicPlan[]> {
  const plans = await queryPublishedPlans(client)

  if (plans.length === 0) {
    return []
  }

  const versions = await queryPublishedVersions(
    client,
    plans.map((plan) => plan.id)
  )
  const latest = selectLatestVersions(plans, versions)
  const versionIds = latest
    .map((entry) => entry.versionId)
    .filter((id): id is string => id !== null)

  const prices = await queryActivePrices(client, versionIds)
  const entitlements = await queryPlanEntitlements(client, versionIds)
  const features = await queryFeatureDefinitions(client)

  return buildPublicPlans({
    plans,
    versions,
    prices,
    entitlements,
    features,
  })
}
