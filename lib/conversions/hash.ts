/**
 * Normalization and hashing for provider matching data.
 *
 * Requirement 18.4: user data sent for matching is normalized and SHA-256
 * hashed. Each provider specifies the normalization (Meta: trim, lowercase,
 * digits-only for a phone), so the adapters normalize through here and the raw
 * value never leaves the process.
 */

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

/** SHA-256, lowercase hex. */
export async function sha256Hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))
}

/** Trims and lowercases. Empty becomes null so it is not sent as a blank field. */
export function normalizeText(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase() ?? ""

  return trimmed.length > 0 ? trimmed : null
}

/** Digits only, which is what a phone match expects. */
export function normalizePhone(value: string | null | undefined): string | null {
  const digits = value?.replace(/[^0-9]/g, "") ?? ""

  return digits.length > 0 ? digits : null
}

/**
 * Hashes a normalized value, or returns null.
 *
 * Never hashes the empty string: a hash of "" is a real, constant value that
 * would match every other blank field the provider ever received.
 */
export async function hashMatched(
  value: string | null,
  normalize: (input: string) => string | null
): Promise<string | null> {
  const normalized = normalize(value ?? "")

  return normalized ? sha256Hex(normalized) : null
}
