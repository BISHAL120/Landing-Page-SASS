/**
 * TOTP helper for local development and tests.
 *
 * Supabase stores a base32 TOTP secret; this reproduces the 6-digit code an
 * authenticator app would generate, so the MFA flow can be exercised without a
 * physical device.
 */
import { createHmac } from "node:crypto"

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/=+$/, "").replace(/\s/g, "")

  let bits = 0
  let value = 0
  const bytes: number[] = []

  for (const character of cleaned) {
    const index = BASE32_ALPHABET.indexOf(character)

    if (index === -1) {
      throw new Error(`Invalid base32 character: ${character}`)
    }

    value = (value << 5) | index
    bits += 5

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }

  return Buffer.from(bytes)
}

/** RFC 6238 TOTP, SHA-1, 6 digits, 30-second period. */
export function generateTotp(secret: string, at: number = Date.now()): string {
  const counter = Math.floor(at / 1000 / 30)

  const counterBuffer = Buffer.alloc(8)
  counterBuffer.writeUInt32BE(Math.floor(counter / 2 ** 32), 0)
  counterBuffer.writeUInt32BE(counter % 2 ** 32, 4)

  const digest = createHmac("sha1", base32Decode(secret))
    .update(counterBuffer)
    .digest()

  const offset = digest[digest.length - 1] & 0x0f

  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff)

  return (binary % 1_000_000).toString().padStart(6, "0")
}
