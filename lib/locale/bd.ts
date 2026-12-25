/**
 * Bangladesh defaults for the launch focus.
 *
 * Everything that pins the product to Bangladesh lives here so the choices are
 * visible in one file: the display locale, the time zone, the launch currency,
 * the mobile-number rules and the address vocabulary the later checkout address
 * form will use.
 *
 * The UI stays in English for now. Bangla is a later product decision, so this
 * module fixes format and rules, not translation.
 */

/** Locale used for numbers, prices and dates. */
export const BD_LOCALE = "en-BD"

/** Every date/time shown to a merchant or shopper is in Dhaka time. */
export const BD_TIME_ZONE = "Asia/Dhaka"

/** The only currency offered at launch. */
export const BD_CURRENCY = "BDT"

/** Clear message for a phone field that is not a Bangladeshi mobile number. */
export const BD_PHONE_ERROR =
  "Enter a valid Bangladeshi mobile number (01XXXXXXXXX or +8801XXXXXXXXX)."

/**
 * Normalises a Bangladeshi mobile number to E.164 (`+8801XXXXXXXXX`).
 *
 * Accepts local (`01XXXXXXXXX`), `+880` and bare `880` forms, with common
 * separators removed. Operator prefixes are 013-019; anything else (foreign
 * numbers, wrong length, missing digits) returns null.
 */
export function normalizeBdPhone(value: string): string | null {
  const cleaned = value.trim().replace(/[\s()-]/g, "")

  if (!/^(?:\+?8801|01)[3-9]\d{8}$/.test(cleaned)) {
    return null
  }

  const digits = cleaned.startsWith("+") ? cleaned.slice(1) : cleaned

  return digits.startsWith("880")
    ? `+${digits}`
    : `+880${digits.slice(1)}`
}

export function isValidBdPhone(value: string): boolean {
  return normalizeBdPhone(value) !== null
}

/** Whether a currency code is the launch currency. */
export function isBdtCurrency(currency: string): boolean {
  return currency.trim().toUpperCase() === BD_CURRENCY
}

/**
 * The eight administrative divisions of Bangladesh.
 *
 * Exported for the Phase C checkout address form. The orders/customer tables
 * have no address columns yet, so this is the validation vocabulary only; no
 * existing order shape changes.
 */
export const BD_DIVISIONS = [
  "Barishal",
  "Chattogram",
  "Dhaka",
  "Khulna",
  "Mymensingh",
  "Rajshahi",
  "Rangpur",
  "Sylhet",
] as const

export type BdDivision = (typeof BD_DIVISIONS)[number]

/** A Bangladeshi postal code is four digits. */
export function isBdPostalCode(value: string): boolean {
  return /^\d{4}$/.test(value.trim())
}
