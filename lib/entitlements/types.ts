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
  | ReservedUsage
  | LimitReached
  | { kind: "ERROR"; message: string }

export type SectionInstallDecision = {
  allowed: boolean
  /** `FREE`, `PLAN`, `GRANT` or `PURCHASE` when allowed. */
  source: string | null
  reason: string | null
}
