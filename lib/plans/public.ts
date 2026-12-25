import type { PoolClient } from "pg"

import { databaseError } from "@/lib/db/errors"
import { withPublicTransaction } from "@/lib/db/tenant"

import {
  buildPublicPlans,
  queryActivePrices,
  queryFeatureDefinitions,
  queryPlanEntitlements,
  queryPublishedPlans,
  queryPublishedVersions,
  selectLatestVersions,
  type PublicPlan,
} from "./catalogue"

/**
 * The plans visitors see on the pricing page.
 *
 * Read through public-actor transactions, which RLS already permits: plans,
 * versions, prices, features and entitlements are all public catalogue data. No
 * session, no service role, and safe to cache.
 */

export type { PublicPlan } from "./catalogue"
export { describePlanLimit } from "./catalogue"

export async function listPublicPlans(): Promise<PublicPlan[]> {
  let loaded: Awaited<ReturnType<typeof loadCatalogueShell>>

  try {
    loaded = await withPublicTransaction(loadCatalogueShell)
  } catch (error) {
    // Logged rather than silently rendered as an empty section: a failed read
    // and a catalogue with no published plans look identical on the page, and
    // only one of them is somebody's problem to fix.
    console.error(
      "[plans] could not read the public catalogue:",
      databaseError(error).message
    )
    return []
  }

  const { plans, versions } = loaded

  if (plans.length === 0) {
    // Better an empty section than a page advertising prices nobody can be
    // charged: a visitor who sees no plans asks, and that is the right outcome.
    return []
  }

  // The newest published version of each plan is the one being sold.
  const latest = selectLatestVersions(plans, versions)
  const versionIds = latest
    .map((entry) => entry.versionId)
    .filter((id): id is string => id !== null)

  const [prices, entitlements, features] = await Promise.all([
    withPublicTransaction((client) =>
      queryActivePrices(client, versionIds)
    ).catch(() => []),
    withPublicTransaction((client) =>
      queryPlanEntitlements(client, versionIds)
    ).catch(() => []),
    withPublicTransaction(queryFeatureDefinitions).catch(() => []),
  ])

  return buildPublicPlans({
    plans,
    versions,
    prices,
    entitlements,
    features,
  })
}

async function loadCatalogueShell(client: PoolClient) {
  const plans = await queryPublishedPlans(client)

  if (plans.length === 0) {
    return { plans, versions: [] }
  }

  const versions = await queryPublishedVersions(
    client,
    plans.map((plan) => plan.id)
  )

  return { plans, versions }
}
