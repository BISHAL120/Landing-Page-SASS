export type RiskLevel = "LOW" | "MEDIUM" | "HIGH"

export type RiskInputs = {
  totalOrders: number
  returnedOrders: number
  duplicateFlags: number
  incompleteCount: number
}

export type RiskFactor = {
  key: "return_rate" | "duplicates" | "incomplete"
  label: string
  value: number
  points: number
}

export type RiskAssessment = {
  score: number
  level: RiskLevel
  returnRate: number
  factors: RiskFactor[]
  /** Explicitly says the score is not fed by any external/fraud network. */
  scopeLabel: "Own-store history only"
  disclaimer: string
}

export const RISK_SCOPE_LABEL = "Own-store history only" as const
export const RISK_DISCLAIMER =
  "Based only on this store's own order history — no external data is used."

export const RISK_LEVEL_LABELS: Record<RiskLevel, string> = {
  LOW: "Low risk",
  MEDIUM: "Medium risk",
  HIGH: "High risk",
}

function clampScore(value: number): number {
  return Math.min(Math.max(Math.round(value), 0), 100)
}

/**
 * Deterministic, explainable risk score from own-store history only.
 *
 *   return rate  -> up to 50 points (weighted by returned / total orders)
 *   duplicate flags -> 15 points each, capped at 30
 *   incomplete leads -> 5 points each, capped at 20
 */
export function computeRiskAssessment(input: RiskInputs): RiskAssessment {
  const totalOrders = Math.max(0, Math.trunc(input.totalOrders))
  const returnedOrders = Math.min(
    Math.max(0, Math.trunc(input.returnedOrders)),
    totalOrders
  )
  const duplicateFlags = Math.max(0, Math.trunc(input.duplicateFlags))
  const incompleteCount = Math.max(0, Math.trunc(input.incompleteCount))

  const returnRate = totalOrders === 0 ? 0 : returnedOrders / totalOrders
  const returnPoints = clampScore(returnRate * 50)
  const duplicatePoints = Math.min(duplicateFlags * 15, 30)
  const incompletePoints = Math.min(incompleteCount * 5, 20)

  const score = clampScore(returnPoints + duplicatePoints + incompletePoints)
  const level: RiskLevel = score >= 60 ? "HIGH" : score >= 30 ? "MEDIUM" : "LOW"

  return {
    score,
    level,
    returnRate,
    factors: [
      {
        key: "return_rate",
        label: "Return rate by phone",
        value: returnRate,
        points: returnPoints,
      },
      {
        key: "duplicates",
        label: "Duplicate-order flags",
        value: duplicateFlags,
        points: duplicatePoints,
      },
      {
        key: "incomplete",
        label: "Incomplete checkouts",
        value: incompleteCount,
        points: incompletePoints,
      },
    ],
    scopeLabel: RISK_SCOPE_LABEL,
    disclaimer: RISK_DISCLAIMER,
  }
}
