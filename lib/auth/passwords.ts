import {
  hash as argon2Hash,
  parseOptions,
  verify as argon2Verify,
  type Options,
} from "@node-rs/argon2"

/**
 * Password hashing with Argon2id.
 *
 * Choice: @node-rs/argon2 installed and loaded cleanly in this environment, so
 * we use its Argon2id implementation instead of falling back to bcryptjs or
 * node:crypto scrypt. Argon2id is the OWASP-recommended KDF, and the native
 * binding is the same one the library recommends for production.
 *
 * Parameters follow the OWASP Password Storage Cheat Sheet minimum for
 * Argon2id: 19 MiB memory (19456 KiB), 2 iterations, 1 degree of parallelism,
 * 32-byte output, version 0x13. Verification is done by the argon2 crate's
 * constant-time comparison; we do not decode and compare the digest ourselves.
 */

const ARGON2_ALGORITHM_ID: NonNullable<Options["algorithm"]> =
  2 as NonNullable<Options["algorithm"]> // Algorithm.Argon2id
const ARGON2_VERSION_ID: NonNullable<Options["version"]> =
  1 as NonNullable<Options["version"]> // Version.V0x13

const MEMORY_COST_KIB = 19_456
const TIME_COST = 2
const PARALLELISM = 1
const OUTPUT_LENGTH = 32

export const PASSWORD_HASH_OPTIONS: Readonly<Options> = {
  algorithm: ARGON2_ALGORITHM_ID,
  version: ARGON2_VERSION_ID,
  memoryCost: MEMORY_COST_KIB,
  timeCost: TIME_COST,
  parallelism: PARALLELISM,
  outputLen: OUTPUT_LENGTH,
}

export const MIN_PASSWORD_LENGTH = 10

/**
 * A real Argon2id hash of a throwaway value, used to equalise login timing when
 * the submitted email has no account. Verifying against a known hash takes the
 * same shape of work as verifying a real user's password, so "unknown email" and
 * "wrong password" do not separate by response time.
 */
export const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$mM0VezaNydTtPaGqkD6w9Q$yKY9tu8EUgWBcLUf+hhJETs3HuKf6tXJTUKnO/ShKkQ"

export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, PASSWORD_HASH_OPTIONS)
}

/**
 * Verifies a password against a stored PHC string. A malformed or empty hash
 * is a failed verification, never an exception that could toggle a branch.
 */
export async function verifyPassword(
  password: string,
  hash: string
): Promise<boolean> {
  if (!hash) {
    return false
  }

  try {
    return await argon2Verify(hash, password)
  } catch {
    return false
  }
}

/** Runs the dummy verification for an unknown-email login attempt. */
export async function verifyDummyPassword(password: string): Promise<void> {
  await verifyPassword(password, DUMMY_PASSWORD_HASH)
}

/**
 * True when a stored hash used weaker or different parameters than the current
 * policy and should be replaced after the next successful login. Parsing lets us
 * keep old hashes verifiable while upgrading them opportunistically.
 */
export function passwordNeedsRehash(hash: string): boolean {
  try {
    const parsed = parseOptions(hash)

    return (
      parsed.algorithm !== ARGON2_ALGORITHM_ID ||
      parsed.version !== ARGON2_VERSION_ID ||
      parsed.memoryCost !== MEMORY_COST_KIB ||
      parsed.timeCost !== TIME_COST ||
      parsed.parallelism !== PARALLELISM ||
      parsed.outputLen !== OUTPUT_LENGTH
    )
  } catch {
    return true
  }
}

export type PasswordPolicyResult =
  | { ok: true }
  | { ok: false; errors: string[] }

/**
 * Password policy: length and one obvious personal-content check, with no
 * composition theatre. Requiring a symbol or mixed case mostly produces
 * predictable substitutions; length and not reusing the email name are the
 * rules that actually raise the guessing cost.
 */
export function validatePassword(
  password: string,
  email?: string
): PasswordPolicyResult {
  const errors: string[] = []
  const length = [...password].length

  if (length < MIN_PASSWORD_LENGTH) {
    errors.push(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  }

  if (email) {
    const localPart = email.trim().toLowerCase().split("@")[0] ?? ""
    const normalizedPassword = password.trim().toLowerCase()

    if (localPart.length > 0 && normalizedPassword === localPart) {
      errors.push("Password must not match your email name.")
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}
