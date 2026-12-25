/**
 * Bangladesh cash-on-delivery rules.
 *
 * Pure and client-safe: the storefront form uses the same functions to show the
 * shopper what delivery and any advance will be, while `create_cod_order` in the
 * database recomputes both from the store's own settings. The client figure is a
 * preview, never the charged amount.
 */

export const COD_DELIVERY_ZONES = ["INSIDE_DHAKA", "OUTSIDE_DHAKA"] as const

export type CodDeliveryZone = (typeof COD_DELIVERY_ZONES)[number]

export const COD_ZONE_LABELS: Record<CodDeliveryZone, string> = {
  INSIDE_DHAKA: "Inside Dhaka",
  OUTSIDE_DHAKA: "Outside Dhaka",
}

export const COD_ADVANCE_TYPES = [
  "NONE",
  "DELIVERY_CHARGE",
  "FIXED",
  "PERCENT",
] as const

export type CodAdvanceType = (typeof COD_ADVANCE_TYPES)[number]

export const COD_ADVANCE_TYPE_LABELS: Record<CodAdvanceType, string> = {
  NONE: "No advance",
  DELIVERY_CHARGE: "Advance equals the delivery charge",
  FIXED: "Fixed advance amount",
  PERCENT: "Percentage of the total",
}

export type CodAdvanceStatus = "NONE" | "PENDING" | "VERIFIED"

export const COD_ADVANCE_STATUS_LABELS: Record<CodAdvanceStatus, string> = {
  NONE: "No advance",
  PENDING: "Advance pending",
  VERIFIED: "Advance verified",
}

export type CodSettings = {
  enabled: boolean
  deliveryInsideDhakaMinor: number
  deliveryOutsideDhakaMinor: number
  freeDeliveryThresholdMinor: number | null
  advanceType: CodAdvanceType
  advanceFixedMinor: number
  advancePercent: number
  bkashNumber: string | null
  nagadNumber: string | null
}

export const EMPTY_COD_SETTINGS: CodSettings = {
  enabled: false,
  deliveryInsideDhakaMinor: 0,
  deliveryOutsideDhakaMinor: 0,
  freeDeliveryThresholdMinor: null,
  advanceType: "NONE",
  advanceFixedMinor: 0,
  advancePercent: 0,
  bkashNumber: null,
  nagadNumber: null,
}

export type CodSettingsRow = {
  cod_enabled?: boolean | null
  delivery_inside_dhaka_minor?: number | null
  delivery_outside_dhaka_minor?: number | null
  free_delivery_threshold_minor?: number | null
  cod_advance_type?: string | null
  cod_advance_fixed_minor?: number | null
  cod_advance_percent?: number | null
  cod_bkash_number?: string | null
  cod_nagad_number?: string | null
}

function nonNegativeInteger(value: number | null | undefined): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : 0
  return Math.max(0, Math.floor(number))
}

function optionalNonNegativeInteger(
  value: number | null | undefined
): number | null {
  if (value === null || value === undefined) {
    return null
  }

  const number = typeof value === "number" && Number.isFinite(value) ? value : 0
  return Math.max(0, Math.floor(number))
}

export function isCodDeliveryZone(value: unknown): value is CodDeliveryZone {
  return (
    typeof value === "string" &&
    (COD_DELIVERY_ZONES as readonly string[]).includes(value)
  )
}

export function isCodAdvanceType(value: unknown): value is CodAdvanceType {
  return (
    typeof value === "string" &&
    (COD_ADVANCE_TYPES as readonly string[]).includes(value)
  )
}

/** Narrows a store_settings row into the settings COD pricing uses. */
export function codSettingsFromStoreSettingsRow(
  row: CodSettingsRow | null | undefined
): CodSettings {
  if (!row) {
    return { ...EMPTY_COD_SETTINGS }
  }

  return {
    enabled: row.cod_enabled === true,
    deliveryInsideDhakaMinor: nonNegativeInteger(
      row.delivery_inside_dhaka_minor
    ),
    deliveryOutsideDhakaMinor: nonNegativeInteger(
      row.delivery_outside_dhaka_minor
    ),
    freeDeliveryThresholdMinor: optionalNonNegativeInteger(
      row.free_delivery_threshold_minor
    ),
    advanceType: isCodAdvanceType(row.cod_advance_type)
      ? row.cod_advance_type
      : "NONE",
    advanceFixedMinor: nonNegativeInteger(row.cod_advance_fixed_minor),
    advancePercent: Math.min(
      100,
      nonNegativeInteger(row.cod_advance_percent)
    ),
    bkashNumber:
      typeof row.cod_bkash_number === "string" &&
      row.cod_bkash_number.length > 0
        ? row.cod_bkash_number
        : null,
    nagadNumber:
      typeof row.cod_nagad_number === "string" &&
      row.cod_nagad_number.length > 0
        ? row.cod_nagad_number
        : null,
  }
}

export type StorefrontCheckoutOptions = {
  cod: {
    enabled: boolean
    advanceType: CodAdvanceType
    advanceFixedMinor: number
    advancePercent: number
    bkashNumber: string | null
    nagadNumber: string | null
  }
  delivery: {
    insideDhakaMinor: number
    outsideDhakaMinor: number
    freeDeliveryThresholdMinor: number | null
  }
}

/** The public checkout payload: numbers and payment numbers, never secrets. */
export function toStorefrontCheckoutOptions(
  settings: CodSettings
): StorefrontCheckoutOptions {
  return {
    cod: {
      enabled: settings.enabled,
      advanceType: settings.advanceType,
      advanceFixedMinor: settings.advanceFixedMinor,
      advancePercent: settings.advancePercent,
      bkashNumber: settings.bkashNumber,
      nagadNumber: settings.nagadNumber,
    },
    delivery: {
      insideDhakaMinor: settings.deliveryInsideDhakaMinor,
      outsideDhakaMinor: settings.deliveryOutsideDhakaMinor,
      freeDeliveryThresholdMinor: settings.freeDeliveryThresholdMinor,
    },
  }
}

export type CodPricingSettings = Pick<
  CodSettings,
  | "deliveryInsideDhakaMinor"
  | "deliveryOutsideDhakaMinor"
  | "freeDeliveryThresholdMinor"
  | "advanceType"
  | "advanceFixedMinor"
  | "advancePercent"
>

/**
 * Delivery charge for a zone, after the store's free-delivery threshold.
 *
 * The threshold is checked against the product subtotal (before delivery), and
 * a null threshold means free delivery is not offered.
 */
export function computeDeliveryChargeMinor(
  subtotalMinor: number,
  settings: CodPricingSettings,
  zone: CodDeliveryZone
): number {
  const subtotal = Math.max(0, Math.floor(subtotalMinor))
  const threshold = settings.freeDeliveryThresholdMinor

  if (threshold !== null && subtotal >= threshold) {
    return 0
  }

  const charge =
    zone === "INSIDE_DHAKA"
      ? settings.deliveryInsideDhakaMinor
      : settings.deliveryOutsideDhakaMinor

  return nonNegativeInteger(charge)
}

/** Advance owed for the order under the store's advance rule. */
export function computeAdvanceMinor(
  subtotalMinor: number,
  deliveryChargeMinor: number,
  settings: Pick<
    CodPricingSettings,
    "advanceType" | "advanceFixedMinor" | "advancePercent"
  >
): number {
  const totalBeforeAdvance =
    Math.max(0, Math.floor(subtotalMinor)) +
    nonNegativeInteger(deliveryChargeMinor)

  let raw = 0

  switch (settings.advanceType) {
    case "DELIVERY_CHARGE":
      raw = nonNegativeInteger(deliveryChargeMinor)
      break
    case "FIXED":
      raw = nonNegativeInteger(settings.advanceFixedMinor)
      break
    case "PERCENT": {
      const percent = Math.min(
        100,
        nonNegativeInteger(settings.advancePercent)
      )
      raw = Math.floor((totalBeforeAdvance * percent) / 100)
      break
    }
    default:
      raw = 0
  }

  return Math.max(0, Math.min(totalBeforeAdvance, raw))
}

export type CodTotals = {
  subtotalMinor: number
  deliveryChargeMinor: number
  advanceMinor: number
  advanceStatus: CodAdvanceStatus
  /** Product + delivery - advance. */
  totalMinor: number
  /** What is still collected; the advance only reduces this once verified. */
  amountDueMinor: number
}

export function computeCodTotals(input: {
  unitPriceMinor: number
  quantity: number
  settings: CodPricingSettings
  zone: CodDeliveryZone
  advanceVerified?: boolean
}): CodTotals {
  const quantity = Math.max(1, Math.floor(input.quantity))
  const subtotalMinor =
    nonNegativeInteger(input.unitPriceMinor) * quantity
  const deliveryChargeMinor = computeDeliveryChargeMinor(
    subtotalMinor,
    input.settings,
    input.zone
  )
  const advanceMinor = computeAdvanceMinor(
    subtotalMinor,
    deliveryChargeMinor,
    input.settings
  )
  const totalMinor = subtotalMinor + deliveryChargeMinor - advanceMinor
  const advanceStatus: CodAdvanceStatus =
    advanceMinor > 0
      ? input.advanceVerified
        ? "VERIFIED"
        : "PENDING"
      : "NONE"

  return {
    subtotalMinor,
    deliveryChargeMinor,
    advanceMinor,
    advanceStatus,
    totalMinor,
    amountDueMinor:
      advanceStatus === "PENDING"
        ? subtotalMinor + deliveryChargeMinor
        : totalMinor,
  }
}

/** Trims a customer-entered transaction ID. Comparisons are case-insensitive. */
export function normalizeCodTrxId(value: string): string {
  return value.trim()
}
