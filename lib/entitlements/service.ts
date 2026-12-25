import { getCurrentUser } from "@/lib/auth/session"
import { databaseError } from "@/lib/db/errors"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import {
  canUseFeatureFromDb,
  checkSectionOwnershipFromDb,
  commitUsageFromDb,
  getEntitlementFromDb,
  getLimitFromDb,
  getUsageFromDb,
  releaseUsageFromDb,
  reserveUsageFromDb,
} from "./repository"
import type {
  Entitlement,
  LimitReached,
  ReserveUsageResult,
  SectionInstallDecision,
  UsageSnapshot,
} from "./types"

export type {
  Entitlement,
  EntitlementSource,
  LimitReached,
  ReservedUsage,
  ReserveUsageResult,
  SectionInstallDecision,
  UsageSnapshot,
} from "./types"

/**
 * Entitlement service (requirement 8.3).
 *
 * All feature and limit decisions go through here. Nothing in the application
 * should inspect a plan name: that is the pattern the requirement exists to
 * prevent, because scattered plan checks drift out of sync.
 *
 * The rules themselves live in the database, in the functions from migration
 * 20260911000003. This module is the typed boundary that server code calls, and
 * it keeps raw database error shapes from leaking into domain code.
 */

async function currentUserId(): Promise<string | null> {
  const user = await getCurrentUser()
  return user?.id ?? null
}

/**
 * The effective entitlement for one feature, including any active grant.
 */
export async function getEntitlement(
  workspaceId: string,
  featureKey: string
): Promise<Entitlement> {
  const userId = await currentUserId()

  if (!userId) {
    return { granted: false, value: null, source: "NONE" }
  }

  try {
    return await withControlPlaneTransaction(
      { userId, workspaceId, actor: "user" },
      (client) => getEntitlementFromDb(client, workspaceId, featureKey)
    )
  } catch {
    return { granted: false, value: null, source: "NONE" }
  }
}

export async function canUseFeature(
  workspaceId: string,
  featureKey: string
): Promise<boolean> {
  const userId = await currentUserId()

  if (!userId) {
    return false
  }

  try {
    return await withControlPlaneTransaction(
      { userId, workspaceId, actor: "user" },
      (client) => canUseFeatureFromDb(client, workspaceId, featureKey)
    )
  } catch {
    return false
  }
}

/**
 * The numeric limit for a metered resource. Null means unlimited.
 *
 * Returns null rather than throwing when the feature is not granted, because
 * callers frequently ask about limits purely to render them.
 */
export async function getLimit(
  workspaceId: string,
  resourceKey: string
): Promise<number | null> {
  const userId = await currentUserId()

  if (!userId) {
    return 0
  }

  try {
    return await withControlPlaneTransaction(
      { userId, workspaceId, actor: "user" },
      (client) => getLimitFromDb(client, workspaceId, resourceKey)
    )
  } catch {
    return 0
  }
}

export async function getUsage(
  workspaceId: string,
  resourceKey: string
): Promise<UsageSnapshot | null> {
  const userId = await currentUserId()

  if (!userId) {
    return null
  }

  try {
    return await withControlPlaneTransaction(
      { userId, workspaceId, actor: "user" },
      (client) => getUsageFromDb(client, workspaceId, resourceKey)
    )
  } catch {
    return null
  }
}

/**
 * Holds capacity against a metered limit.
 *
 * `idempotencyKey` is required, not optional: a retried request must return the
 * original reservation instead of consuming the limit twice (requirement 8.4).
 */
export async function reserveUsage(input: {
  workspaceId: string
  resourceKey: string
  amount: number
  idempotencyKey: string
}): Promise<ReserveUsageResult> {
  const userId = await currentUserId()

  if (!userId) {
    return { kind: "ERROR", message: "Not authenticated" }
  }

  try {
    return await withControlPlaneTransaction(
      {
        userId,
        workspaceId: input.workspaceId,
        actor: "user",
      },
      (client) => reserveUsageFromDb(client, input)
    )
  } catch (error) {
    return { kind: "ERROR", message: databaseError(error).message }
  }
}

/** Turns a held reservation into committed consumption. Idempotent. */
export async function commitUsage(
  reservationId: string,
  resourceId?: string
): Promise<boolean> {
  const userId = await currentUserId()

  if (!userId) {
    return false
  }

  try {
    return await withControlPlaneTransaction(
      { userId, actor: "user" },
      (client) => commitUsageFromDb(client, reservationId, resourceId)
    )
  } catch {
    return false
  }
}

/** Returns held capacity after a failure or cancellation. Idempotent. */
export async function releaseUsage(reservationId: string): Promise<boolean> {
  const userId = await currentUserId()

  if (!userId) {
    return false
  }

  try {
    return await withControlPlaneTransaction(
      { userId, actor: "user" },
      (client) => releaseUsageFromDb(client, reservationId)
    )
  } catch {
    return false
  }
}

/**
 * Runs an operation under a usage reservation.
 *
 * Reserves, runs, then commits on success or releases on failure — so a thrown
 * error can never leak held capacity and quietly shrink the customer's quota.
 */
export async function withUsage<T>(
  input: {
    workspaceId: string
    resourceKey: string
    amount: number
    idempotencyKey: string
  },
  operation: () => Promise<T>
): Promise<
  | { ok: true; value: T }
  | { ok: false; reason: LimitReached | { kind: "ERROR"; message: string } }
> {
  const reservation = await reserveUsage(input)

  if (reservation.kind !== "RESERVED") {
    return { ok: false, reason: reservation }
  }

  try {
    const value = await operation()
    await commitUsage(reservation.reservationId)
    return { ok: true, value }
  } catch (error) {
    await releaseUsage(reservation.reservationId)
    throw error
  }
}

/**
 * The entitlements a dashboard needs to render limits, in one round trip.
 */
export async function getUsageOverview(
  workspaceId: string,
  resourceKeys: readonly string[]
): Promise<Record<string, UsageSnapshot | null>> {
  const entries = await Promise.all(
    resourceKeys.map(
      async (key) => [key, await getUsage(workspaceId, key)] as const
    )
  )

  return Object.fromEntries(entries)
}

// ---------------------------------------------------------------------------
// Marketplace sections (requirement 8.3)
// ---------------------------------------------------------------------------
// The rule itself — `can_install_section` / `can_install_sections` — lives in the
// database, beside the ownership, entitlement and allowance data it needs. This
// module is the typed boundary server code calls, so nothing in the application
// re-derives "may this workspace use this section".

/**
 * The batched install decision, used by the catalogue to render what a workspace
 * can and cannot use — one round trip for the whole catalogue — and by the save
 * path to gate the sections a save is adding.
 *
 * The save path does not write through this: `sync_section_installations` decides
 * *and* writes in one transaction, so a document cannot be half-installed. Both
 * go through the same SQL rule, which is why the answer the catalogue shows and
 * the answer a save enforces cannot drift apart.
 *
 * **A missing entry means "could not ask", never "refused".** On any failure this
 * returns an empty map rather than a denial for every key, because the save path
 * treats a refusal as "remove this section from the page". Turning a transient
 * read failure into that would delete a merchant's work over a dropped request.
 * Callers on a write path must check that every key they asked about is present.
 */
export async function checkSectionOwnership(
  workspaceId: string,
  registryKeys: readonly string[]
): Promise<Record<string, SectionInstallDecision>> {
  if (registryKeys.length === 0) {
    return {}
  }

  const userId = await currentUserId()

  if (!userId) {
    console.error(
      "[marketplace] could not read the install gate:",
      "Not authenticated"
    )
    return {}
  }

  try {
    return await withControlPlaneTransaction(
      { userId, workspaceId, actor: "user" },
      (client) => checkSectionOwnershipFromDb(client, workspaceId, registryKeys)
    )
  } catch (error) {
    console.error(
      "[marketplace] could not read the install gate:",
      databaseError(error).message
    )
    return {}
  }
}
