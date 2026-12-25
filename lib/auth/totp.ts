import { createHmac, randomBytes } from "node:crypto"

import { constantTimeEqual, hashToken } from "./tokens"

/**
 * RFC 6238 TOTP and single-use recovery codes.
 *
 * Implemented with node:crypto HMAC-SHA1 rather than an external dependency:
 * the algorithm is small, well specified and testable against the RFC's own
 * vectors, so there is no reason to pull in another auth library. The secret is
 * 160 random bits (20 bytes), the RFC 4226 recommendation, encoded as base32
 * without padding.
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
const DEFAULT_TOTP_PERIOD_SECONDS = 30
const DEFAULT_TOTP_DIGITS = 6
const DEFAULT_TOTP_WINDOW = 1
const TOTP_SECRET_BYTES = 20

export function base32Encode(bytes: Uint8Array): string {
  let output = ""
  let buffer = 0
  let bits = 0

  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8

    while (bits >= 5) {
      bits -= 5
      output += BASE32_ALPHABET[(buffer >>> bits) & 31]
    }

    buffer &= bits === 0 ? 0 : (1 << bits) - 1
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31]
  }

  return output
}

export function base32Decode(input: string): Buffer {
  const cleaned = input
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/=+$/, "")

  if (cleaned.length === 0) {
    throw new Error("TOTP secret is empty.")
  }

  let buffer = 0
  let bits = 0
  const bytes: number[] = []

  for (const character of cleaned) {
    const index = BASE32_ALPHABET.indexOf(character)

    if (index === -1) {
      throw new Error(`Invalid base32 character: ${character}`)
    }

    buffer = (buffer << 5) | index
    bits += 5

    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >>> bits) & 0xff)
      buffer &= bits === 0 ? 0 : (1 << bits) - 1
    }
  }

  return Buffer.from(bytes)
}

export function generateTotpSecret(
  byteLength: number = TOTP_SECRET_BYTES
): string {
  if (!Number.isInteger(byteLength) || byteLength < 16) {
    throw new Error("TOTP secrets need at least 16 random bytes.")
  }

  return base32Encode(randomBytes(byteLength))
}

export function totpTimeStep(
  atMs: number | Date = Date.now(),
  periodSeconds: number = DEFAULT_TOTP_PERIOD_SECONDS
): number {
  const milliseconds = atMs instanceof Date ? atMs.getTime() : atMs

  if (!Number.isFinite(milliseconds)) {
    throw new Error("TOTP time must be a finite timestamp.")
  }

  if (!Number.isFinite(periodSeconds) || periodSeconds <= 0) {
    throw new Error("TOTP period must be a positive number of seconds.")
  }

  const step = Math.floor(milliseconds / 1000 / periodSeconds)

  if (!Number.isSafeInteger(step) || step < 0) {
    throw new Error("TOTP time step is outside the supported range.")
  }

  return step
}

export function hotp(
  secretBase32: string,
  counter: number | bigint,
  digits: number = DEFAULT_TOTP_DIGITS
): string {
  if (!Number.isInteger(digits) || digits < 6 || digits > 10) {
    throw new Error("HOTP digits must be an integer from 6 to 10.")
  }

  const counterValue = typeof counter === "bigint" ? counter : BigInt(counter)

  if (counterValue < BigInt(0)) {
    throw new Error("HOTP counter cannot be negative.")
  }

  const counterBuffer = Buffer.alloc(8)
  counterBuffer.writeBigUInt64BE(counterValue)

  const digest = createHmac("sha1", base32Decode(secretBase32))
    .update(counterBuffer)
    .digest()

  const offset = digest[digest.length - 1] & 0x0f
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff)

  return (binary % 10 ** digits).toString().padStart(digits, "0")
}

export type TotpGenerationOptions = {
  at?: number | Date
  digits?: number
  period?: number
}

export function generateTotp(
  secretBase32: string,
  options: TotpGenerationOptions = {}
): string {
  const digits = options.digits ?? DEFAULT_TOTP_DIGITS
  const period = options.period ?? DEFAULT_TOTP_PERIOD_SECONDS
  const step = totpTimeStep(options.at ?? Date.now(), period)

  return hotp(secretBase32, step, digits)
}

/**
 * Replay guard interface for TOTP verification.
 *
 * A code stays valid for its ±1 step window, so the same code would otherwise
 * be accepted more than once. The service persists the highest accepted step
 * against the factor; the interface keeps the algorithm testable without a
 * database.
 */
export type TotpReplayGuard = {
  getLastUsedStep(): Promise<number | null> | number | null
  setLastUsedStep(step: number): Promise<void> | void
}

export type VerifyTotpOptions = {
  at?: number | Date
  window?: number
  digits?: number
  period?: number
  replayGuard?: TotpReplayGuard
}

export type VerifyTotpResult =
  | { ok: true; step: number }
  | { ok: false; reason: "invalid" | "replayed" }

/**
 * Verifies a TOTP code with a ±window step tolerance for clock drift.
 *
 * The code is compared in constant time, and a matched step that is not newer
 * than the last accepted step is rejected as a replay rather than accepted
 * again.
 */
export async function verifyTotp(
  secretBase32: string,
  code: string,
  options: VerifyTotpOptions = {}
): Promise<VerifyTotpResult> {
  const digits = options.digits ?? DEFAULT_TOTP_DIGITS
  const period = options.period ?? DEFAULT_TOTP_PERIOD_SECONDS
  const window = options.window ?? DEFAULT_TOTP_WINDOW

  if (!Number.isInteger(window) || window < 0 || window > 10) {
    throw new Error("TOTP window must be an integer from 0 to 10.")
  }

  const candidateCode = code.trim()

  if (!new RegExp(`^\\d{${digits}}$`).test(candidateCode)) {
    return { ok: false, reason: "invalid" }
  }

  const currentStep = totpTimeStep(options.at ?? Date.now(), period)
  const offsets = [0]

  for (let distance = 1; distance <= window; distance += 1) {
    offsets.push(-distance, distance)
  }

  let matchedStep: number | null = null

  for (const offset of offsets) {
    const step = currentStep + offset

    if (step < 0) {
      continue
    }

    const expected = hotp(secretBase32, step, digits)

    if (constantTimeEqual(candidateCode, expected)) {
      matchedStep = step
      break
    }
  }

  if (matchedStep === null) {
    return { ok: false, reason: "invalid" }
  }

  if (options.replayGuard) {
    const lastUsedStep = await options.replayGuard.getLastUsedStep()

    if (
      lastUsedStep !== null &&
      lastUsedStep !== undefined &&
      matchedStep <= lastUsedStep
    ) {
      return { ok: false, reason: "replayed" }
    }

    await options.replayGuard.setLastUsedStep(matchedStep)
  }

  return { ok: true, step: matchedStep }
}

export type TotpUriInput = {
  secret: string
  accountName: string
  issuer?: string
  digits?: number
  period?: number
  algorithm?: "SHA1" | "SHA256" | "SHA512"
}

/** Builds the standard otpauth:// URI an authenticator app imports. */
export function buildTotpUri(input: TotpUriInput): string {
  const issuer = input.issuer ?? "Bikry"
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(input.accountName)}`
  const params = new URLSearchParams({
    secret: input.secret,
    issuer,
    algorithm: input.algorithm ?? "SHA1",
    digits: String(input.digits ?? DEFAULT_TOTP_DIGITS),
    period: String(input.period ?? DEFAULT_TOTP_PERIOD_SECONDS),
  })

  return `otpauth://totp/${label}?${params.toString()}`
}

// ---------------------------------------------------------------------------
// Recovery codes
// ---------------------------------------------------------------------------

const RECOVERY_CODE_BYTES = 10
const RECOVERY_CODE_GROUPS_OF = 4
export const RECOVERY_CODE_COUNT = 10

/**
 * Normalises user input before hashing: recovery codes are shown grouped with
 * hyphens and are case-insensitive when typed back.
 */
export function normalizeRecoveryCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s-]+/g, "")
}

/**
 * Generates a batch of high-entropy recovery codes. 80 bits per code (10 bytes
 * in base32) is far beyond online guessing range; each code is grouped for
 * readability only.
 */
export function generateRecoveryCodes(
  count: number = RECOVERY_CODE_COUNT
): string[] {
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new Error("Recovery code count must be an integer from 1 to 100.")
  }

  const codes = new Set<string>()

  while (codes.size < count) {
    const encoded = base32Encode(randomBytes(RECOVERY_CODE_BYTES))
    const groups = encoded.match(
      new RegExp(`.{1,${RECOVERY_CODE_GROUPS_OF}}`, "g")
    )

    codes.add((groups ?? [encoded]).join("-"))
  }

  return [...codes]
}

/** Only the hash is stored; a database leak cannot be turned into usable codes. */
export function hashRecoveryCode(code: string): string {
  return hashToken(normalizeRecoveryCode(code))
}

export type StoredRecoveryCode = {
  id: string
  codeHash: string
  usedAt: Date | null
}

export type RecoveryCodeStore = {
  listRecoveryCodes(
    userId: string
  ): Promise<StoredRecoveryCode[]> | StoredRecoveryCode[]
  /**
   * Must return true only when this call actually marked the row used, so two
   * concurrent redemptions cannot both succeed.
   */
  markRecoveryCodeUsed(id: string, usedAt: Date): Promise<boolean> | boolean
}

/**
 * Redeems one recovery code. All unused hashes are compared in constant time,
 * then the chosen row is claimed conditionally; a second use returns false.
 */
export async function consumeRecoveryCode(
  code: string,
  userId: string,
  store: RecoveryCodeStore,
  now: Date = new Date()
): Promise<boolean> {
  const normalized = normalizeRecoveryCode(code)

  if (normalized.length === 0) {
    return false
  }

  const candidateHash = hashRecoveryCode(normalized)
  const storedCodes = await store.listRecoveryCodes(userId)
  let matchedId: string | null = null

  for (const stored of storedCodes) {
    if (stored.usedAt !== null) {
      continue
    }

    if (constantTimeEqual(candidateHash, stored.codeHash)) {
      matchedId = stored.id
    }
  }

  if (matchedId === null) {
    return false
  }

  return store.markRecoveryCodeUsed(matchedId, now)
}
