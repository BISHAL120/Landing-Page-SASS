/**
 * Encryption for the Conversions API token.
 *
 * The token is a bearer credential for the merchant's ad account, so it is
 * encrypted before it reaches the database and decrypted only inside the
 * delivery worker (requirement 26). The key lives in an application secret, not
 * in the database, so a database dump alone does not yield a usable token.
 *
 * AES-GCM rather than a bare hash, because the token must be recoverable to be
 * used, and authenticated so a tampered ciphertext fails to decrypt rather than
 * decrypting to something else.
 */

const KEY_ENV = "CONVERSION_TOKEN_KEY"
const IV_BYTES = 12
const KEY_BYTES = 32

/** Whether a key is configured, for a surface that should say so. */
export function conversionTokenKeyConfigured(): boolean {
  return Boolean(process.env[KEY_ENV]?.trim())
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)

  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function toBase64(bytes: Uint8Array): string {
  let binary = ""

  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary)
}

/**
 * A copy backed by a plain `ArrayBuffer`.
 *
 * Web Crypto's types take `BufferSource`, and a `Uint8Array` whose buffer could
 * be shared (which is what a slice or a decoded string gives you) is not
 * assignable to it. Copying is cheap here - 16 to 32 bytes - and removes the
 * cast that would otherwise be needed at every call.
 */
function bufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength)

  new Uint8Array(copy).set(bytes)

  return copy
}

/**
 * The master key, decoded.
 *
 * Accepts base64 or hex, because both are what `openssl rand` produces
 * depending on the flag, and a 32-byte key is required by AES-256. A wrong
 * length is a configuration fault that would otherwise surface as a decrypt
 * failure on every delivery, so it is raised here with the reason.
 */
function masterKey(): Uint8Array {
  const raw = process.env[KEY_ENV]?.trim()

  if (!raw) {
    throw new Error(`${KEY_ENV} is not set. Conversion delivery is unavailable.`)
  }

  const bytes = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Uint8Array.from(raw.match(/.{2}/g) ?? [], (pair) => parseInt(pair, 16))
    : fromBase64(raw)

  if (bytes.length !== KEY_BYTES) {
    throw new Error(`${KEY_ENV} must decode to ${KEY_BYTES} bytes.`)
  }

  return bytes
}

async function importKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", bufferOf(masterKey()), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ])
}

/**
 * Encrypts a token, returning the ciphertext and a display hint.
 *
 * The hint is the last few characters, which is enough for a merchant to
 * recognise *which* token is stored without revealing it.
 */
export async function encryptConversionToken(
  plainToken: string
): Promise<{ ciphertext: string; hint: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const key = await importKey()

  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: bufferOf(iv) },
      key,
      new TextEncoder().encode(plainToken)
    )
  )

  // The IV is stored in front of the ciphertext rather than alongside it, so a
  // single opaque value is all the database column has to hold.
  const combined = new Uint8Array(iv.length + sealed.length)
  combined.set(iv, 0)
  combined.set(sealed, iv.length)

  return {
    ciphertext: toBase64(combined),
    hint: plainToken.length > 4 ? `…${plainToken.slice(-4)}` : "…",
  }
}

/** Decrypts a stored token. Throws when the key is wrong or the value is not ours. */
export async function decryptConversionToken(ciphertext: string): Promise<string> {
  const combined = fromBase64(ciphertext)

  if (combined.length <= IV_BYTES) {
    throw new Error("Stored conversion token is malformed")
  }

  const key = await importKey()
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bufferOf(combined.subarray(0, IV_BYTES)) },
    key,
    bufferOf(combined.subarray(IV_BYTES))
  )

  return new TextDecoder().decode(plain)
}
