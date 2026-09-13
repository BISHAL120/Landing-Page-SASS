import { createClient } from "@/lib/supabase/server"

/**
 * Entitlement service (requirement 8.3).
 *
 * All feature and limit decisions go through here. Nothing in the application
 * should inspect a plan name: that is the pattern the requirement exists to
 * prevent, because scattered plan checks drift out of sync.
 *
 * The rules themselves live in the database, in the functions from migration
 * 20260911000003. This module is the typed boundary that server code calls,
 * and it keeps Supabase's error shapes from leaking into domain code.
 */

export type EntitlementSource = "GRANT" | "PLAN" | "NONE"

export type Entitlement = {
  granted: boolean
  /** A boolean, a number, or null meaning unlimited. */
  value: boolean | number | null
  source: EntitlementSource
}

export type UsageSnapshot = {
  used: number
  reserved: number
  hardLimit: number | null
  /** Null when the limit is unlimited. */
  remaining: number | null
  periodStart: string
  periodEnd: string
}

export type LimitReached = {
  kind: "LIMIT_REACHED"
  resourceKey: string
}

export type ReservedUsage = { kind: "RESERVED"; reservationId: string }

export type ReserveUsageResult =
  ReservedUsage | LimitReached | { kind: "ERROR"; message: string }

/** Postgres error codes raised by the entitlement functions. */
const LIMIT_EXCEEDED = "P0003"
const NOT_GRANTED = "P0005"

function normalizeValue(raw: unknown): boolean | number | null {
  if (raw === null || raw === undefined) {
    return null
  }

  if (typeof raw === "boolean" || typeof raw === "number") {
    return raw
  }

  // PostgREST returns jsonb numbers as numbers, but a stringified value can
  // arrive if a plan is edited by hand. Coerce rather than misreport a limit.
  if (typeof raw === "string") {
    if (raw === "true") return true
    if (raw === "false") return false

    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  }

  return null
}

/**
 * The effective entitlement for one feature, including any active grant.
 */
export async function getEntitlement(
  workspaceId: string,
  featureKey: string
): Promise<Entitlement> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("get_entitlement", {
    target_workspace_id: workspaceId,
    target_feature_key: featureKey,
  })

  const row = data?.[0]

  if (error || !row) {
    return { granted: false, value: null, source: "NONE" }
  }

  return {
    granted: row.granted === true,
    value: normalizeValue(row.value),
    source: row.source as EntitlementSource,
  }
}

export async function canUseFeature(
  workspaceId: string,
  featureKey: string
): Promise<boolean> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("can_use_feature", {
    target_workspace_id: workspaceId,
    target_feature_key: featureKey,
  })

  if (error) {
    // Fail closed. An unavailable decision must not be treated as permission.
    return false
  }

  return data === true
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
  const entitlement = await getEntitlement(workspaceId, resourceKey)

  if (!entitlement.granted) {
    return 0
  }

  if (entitlement.value === null) {
    return null
  }

  return typeof entitlement.value === "number" ? entitlement.value : 0
}

export async function getUsage(
  workspaceId: string,
  resourceKey: string
): Promise<UsageSnapshot | null> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("get_usage", {
    target_workspace_id: workspaceId,
    target_resource_key: resourceKey,
  })

  const row = data?.[0]

  if (error || !row) {
    return null
  }

  return {
    used: row.used,
    reserved: row.reserved,
    hardLimit: row.hard_limit,
    remaining: row.remaining,
    periodStart: row.period_start,
    periodEnd: row.period_end,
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
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("reserve_usage", {
    target_workspace_id: input.workspaceId,
    target_resource_key: input.resourceKey,
    amount: input.amount,
    idempotency_key: input.idempotencyKey,
  })

  if (error) {
    if (error.code === LIMIT_EXCEEDED) {
      return { kind: "LIMIT_REACHED", resourceKey: input.resourceKey }
    }

    if (error.code === NOT_GRANTED) {
      return { kind: "LIMIT_REACHED", resourceKey: input.resourceKey }
    }

    return { kind: "ERROR", message: error.message }
  }

  return { kind: "RESERVED", reservationId: data }
}

/** Turns a held reservation into committed consumption. Idempotent. */
export async function commitUsage(
  reservationId: string,
  resourceId?: string
): Promise<boolean> {
  const supabase = await createClient()

  const { error } = await supabase.rpc("commit_usage", {
    reservation_id: reservationId,
    resource_id: resourceId ?? undefined,
  })

  return !error
}

/** Returns held capacity after a failure or cancellation. Idempotent. */
export async function releaseUsage(reservationId: string): Promise<boolean> {
  const supabase = await createClient()

  const { error } = await supabase.rpc("release_usage", {
    reservation_id: reservationId,
  })

  return !error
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
 * Why a section was allowed or refused. `reason` is a machine-readable code —
 * `PLAN_LIMIT_REACHED`, `PURCHASE_REQUIRED`, `NOT_PUBLISHED` — which the UI
 * turns into copy.
 */
export type SectionInstallDecision = {
  allowed: boolean
  /** `FREE`, `PLAN`, `GRANT` or `PURCHASE` when allowed. */
  source: string | null
  reason: string | null
}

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

  const supabase = await createClient()

  const { data, error } = await supabase.rpc("can_install_sections", {
    target_workspace_id: workspaceId,
    target_registry_keys: [...registryKeys],
  })

  if (error || !data) {
    console.error(
      "[marketplace] could not read the install gate:",
      error?.message ?? "no rows returned"
    )

    return {}
  }

  return Object.fromEntries(
    data.map((row) => [
      row.registry_key,
      {
        allowed: row.allowed === true,
        source: row.source ?? null,
        reason: row.reason ?? null,
      } satisfies SectionInstallDecision,
    ])
  )
}
