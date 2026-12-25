import { createHash, randomBytes, timingSafeEqual } from "node:crypto"

/**
 * Opaque bearer token helpers.
 *
 * Tokens are random bytes encoded as base64url and handed to the client once.
 * Only their sha256 hash is stored, so a leaked database cannot be replayed as
 * a live session, reset link or verification link. A 32-byte token has 256 bits
 * of entropy, well beyond what brute force can reach.
 */

export const MIN_TOKEN_BYTES = 32

export function generateToken(bytes: number = MIN_TOKEN_BYTES): string {
  if (!Number.isInteger(bytes) || bytes < MIN_TOKEN_BYTES) {
    throw new Error(
      `Tokens require at least ${MIN_TOKEN_BYTES} random bytes; got ${bytes}.`
    )
  }

  return randomBytes(bytes).toString("base64url")
}

/**
 * Hashes a token for storage and lookup.
 *
 * sha256 is enough here because the input is high-entropy random bytes, not a
 * user-chosen password. The digest is hex so it matches the unique text
 * columns and is easy to compare in tests and logs.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex")
}

/**
 * Compares two strings in constant time.
 *
 * timingSafeEqual throws when lengths differ, which would itself leak a length
 * difference; the shorter side is padded into a fixed buffer so the call still
 * runs and returns false without an early length exit.
 */
export function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8")
  const rightBytes = Buffer.from(right, "utf8")
  const length = Math.max(leftBytes.length, rightBytes.length)
  const paddedLeft = Buffer.alloc(length)
  const paddedRight = Buffer.alloc(length)

  leftBytes.copy(paddedLeft)
  rightBytes.copy(paddedRight)

  const equal = timingSafeEqual(paddedLeft, paddedRight)
  return equal && leftBytes.length === rightBytes.length
}
