import { databaseError } from "@/lib/db/errors"
import {
  rpc,
  rpcOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import {
  toIsoString,
  toNumberOrNull,
} from "@/lib/db/values"

import type {
  Entitlement,
  EntitlementSource,
  ReserveUsageResult,
  SectionInstallDecision,
  UsageSnapshot,
} from "./types"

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

  // PostgREST returned jsonb numbers as numbers, but a stringified value can
  // arrive if a plan is edited by hand. Coerce rather than misreport a limit.
  if (typeof raw === "string") {
    if (raw === "true") return true
    if (raw === "false") return false

    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  }

  return null
}

export async function getEntitlementFromDb(
  client: QueryClient,
  workspaceId: string,
  featureKey: string
): Promise<Entitlement> {
  try {
    const row = await rpcOne<{
      granted: boolean | null
      value: unknown
      source: string | null
    }>(client, "get_entitlement", [workspaceId, featureKey])

    if (!row) {
      return { granted: false, value: null, source: "NONE" }
    }

    return {
      granted: row.granted === true,
      value: normalizeValue(row.value),
      source: (row.source ?? "NONE") as EntitlementSource,
    }
  } catch {
    return { granted: false, value: null, source: "NONE" }
  }
}

export async function canUseFeatureFromDb(
  client: QueryClient,
  workspaceId: string,
  featureKey: string
): Promise<boolean> {
  try {
    const value = await rpcScalar<boolean>(client, "can_use_feature", [
      workspaceId,
      featureKey,
    ])
    return value === true
  } catch {
    // Fail closed. An unavailable decision must not be treated as permission.
    return false
  }
}

export async function getLimitFromDb(
  client: QueryClient,
  workspaceId: string,
  resourceKey: string
): Promise<number | null> {
  const entitlement = await getEntitlementFromDb(
    client,
    workspaceId,
    resourceKey
  )

  if (!entitlement.granted) {
    return 0
  }

  if (entitlement.value === null) {
    return null
  }

  return typeof entitlement.value === "number" ? entitlement.value : 0
}

const MEASURED_RESOURCES = new Set(["storage.bytes"])

type RawUsageRow = {
  used: number | null
  reserved: number | null
  hard_limit: number | string | null
  remaining: number | string | null
  period_start: unknown
  period_end: unknown
}

export async function getUsageFromDb(
  client: QueryClient,
  workspaceId: string,
  resourceKey: string
): Promise<UsageSnapshot | null> {
  try {
    const row = await rpcOne<RawUsageRow>(client, "get_usage", [
      workspaceId,
      resourceKey,
    ])

    if (!row) {
      return null
    }

    const snapshot: UsageSnapshot = {
      used: toNumberOrNull(row.used) ?? 0,
      reserved: toNumberOrNull(row.reserved) ?? 0,
      hardLimit: toNumberOrNull(row.hard_limit),
      remaining: toNumberOrNull(row.remaining),
      periodStart: toIsoString(row.period_start),
      periodEnd: toIsoString(row.period_end),
    }

    if (!MEASURED_RESOURCES.has(resourceKey)) {
      return snapshot
    }

    let used: number | null

    try {
      const rawUsed = await rpcScalar<unknown>(
        client,
        "workspace_storage_bytes",
        [workspaceId]
      )
      used = toNumberOrNull(rawUsed)
    } catch {
      return snapshot
    }

    // Falls back to the counter rather than hiding the meter: a number that is
    // wrong in a known direction is easier to notice than a missing one.
    if (used === null) {
      return snapshot
    }

    // The limit comes from the entitlement, not from the counter. A counter holds
    // an `integer` and a byte-scale limit (5 GB on Standard) does not fit one, so
    // `refresh_workspace_limits` deliberately skips these - a workspace that
    // upgraded kept the 100 MB snapshot it was created with, and the meter would
    // have read "of 100 MB" while the endpoint enforced 5 GB.
    const hardLimit = await getLimitFromDb(client, workspaceId, resourceKey)

    return {
      ...snapshot,
      hardLimit,
      used,
      remaining: hardLimit === null ? null : Math.max(hardLimit - used, 0),
    }
  } catch {
    return null
  }
}

export async function reserveUsageFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    resourceKey: string
    amount: number
    idempotencyKey: string
  }
): Promise<ReserveUsageResult> {
  try {
    const reservationId = await rpcScalar<string>(
      client,
      "reserve_usage",
      [
        input.workspaceId,
        input.resourceKey,
        input.amount,
        input.idempotencyKey,
      ]
    )

    if (!reservationId) {
      return { kind: "ERROR", message: "No usage reservation was created" }
    }

    return { kind: "RESERVED", reservationId }
  } catch (error) {
    const info = databaseError(error)

    if (info.code === LIMIT_EXCEEDED || info.code === NOT_GRANTED) {
      return { kind: "LIMIT_REACHED", resourceKey: input.resourceKey }
    }

    return { kind: "ERROR", message: info.message }
  }
}

export async function commitUsageFromDb(
  client: QueryClient,
  reservationId: string,
  resourceId?: string
): Promise<boolean> {
  try {
    await rpc(client, "commit_usage", [reservationId, resourceId ?? null])
    return true
  } catch {
    return false
  }
}

export async function releaseUsageFromDb(
  client: QueryClient,
  reservationId: string
): Promise<boolean> {
  try {
    await rpc(client, "release_usage", [reservationId])
    return true
  } catch {
    return false
  }
}

export async function checkSectionOwnershipFromDb(
  client: QueryClient,
  workspaceId: string,
  registryKeys: readonly string[]
): Promise<Record<string, SectionInstallDecision>> {
  if (registryKeys.length === 0) {
    return {}
  }

  try {
    const rows = await rpc<{
      registry_key: string
      allowed: boolean | null
      source: string | null
      reason: string | null
    }>(client, "can_install_sections", [workspaceId, [...registryKeys]])

    return Object.fromEntries(
      rows.map((row) => [
        row.registry_key,
        {
          allowed: row.allowed === true,
          source: row.source ?? null,
          reason: row.reason ?? null,
        } satisfies SectionInstallDecision,
      ])
    )
  } catch (error) {
    console.error(
      "[marketplace] could not read the install gate:",
      databaseError(error).message
    )
    return {}
  }
}
