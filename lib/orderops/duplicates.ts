import { normalizeBdPhone } from "@/lib/locale/bd"

export const DEFAULT_DUPLICATE_WINDOW_MINUTES = 60
export const MAX_DUPLICATE_WINDOW_MINUTES = 44640

export type DuplicateCandidate = {
  id: string
  storeId: string
  phone: string | null
  totalMinor: number
  productIds: readonly string[]
  createdAt: string
}

export type DuplicateReason = "SAME_AMOUNT" | "SAME_PRODUCT"

export type DuplicateMatch = {
  orderId: string
  reasons: DuplicateReason[]
  createdAt: string
}

export type DuplicateFlag = {
  orderId: string
  reasons: DuplicateReason[]
  matchingOrderIds: string[]
  windowMinutes: number
}

export const DUPLICATE_REASON_LABELS: Record<DuplicateReason, string> = {
  SAME_AMOUNT: "Same amount",
  SAME_PRODUCT: "Same product",
}

export function normalizeDuplicatePhone(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }

  return normalizeBdPhone(value)
}

export function isWithinDuplicateWindow(
  aIso: string,
  bIso: string,
  windowMinutes: number
): boolean {
  const a = Date.parse(aIso)
  const b = Date.parse(bIso)

  if (!Number.isFinite(a) || !Number.isFinite(b) || windowMinutes <= 0) {
    return false
  }

  return Math.abs(a - b) <= windowMinutes * 60_000
}

/**
 * Finds earlier/later orders that look like a duplicate of the candidate:
 * same store, same normalized phone, within the configured time window, and
 * either the same amount or at least one shared product.
 *
 * This only warns the merchant; checkout never blocks on a duplicate.
 */
export function findDuplicateMatches(
  target: DuplicateCandidate,
  candidates: readonly DuplicateCandidate[],
  windowMinutes: number = DEFAULT_DUPLICATE_WINDOW_MINUTES
): DuplicateMatch[] {
  const targetPhone = normalizeDuplicatePhone(target.phone)

  if (!targetPhone) {
    return []
  }

  const targetProducts = new Set(target.productIds.filter(Boolean))
  const matches: DuplicateMatch[] = []

  for (const candidate of candidates) {
    if (
      candidate.id === target.id ||
      candidate.storeId !== target.storeId ||
      normalizeDuplicatePhone(candidate.phone) !== targetPhone ||
      !isWithinDuplicateWindow(target.createdAt, candidate.createdAt, windowMinutes)
    ) {
      continue
    }

    const reasons: DuplicateReason[] = []

    if (candidate.totalMinor === target.totalMinor) {
      reasons.push("SAME_AMOUNT")
    }

    if (candidate.productIds.some((productId) => targetProducts.has(productId))) {
      reasons.push("SAME_PRODUCT")
    }

    if (reasons.length > 0) {
      matches.push({
        orderId: candidate.id,
        reasons,
        createdAt: candidate.createdAt,
      })
    }
  }

  return matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function toDuplicateFlag(
  orderId: string,
  matches: readonly DuplicateMatch[],
  windowMinutes: number
): DuplicateFlag | null {
  if (matches.length === 0) {
    return null
  }

  const reasons = new Set<DuplicateReason>()

  for (const match of matches) {
    for (const reason of match.reasons) {
      reasons.add(reason)
    }
  }

  return {
    orderId,
    reasons: [...reasons],
    matchingOrderIds: matches.map((match) => match.orderId),
    windowMinutes,
  }
}
