import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

/**
 * AES-256-GCM at-rest encryption for TOTP secrets.
 *
 * A TOTP secret is a bearer credential: anyone holding it can produce valid
 * codes. It is encrypted with a key from AUTH_TOTP_ENCRYPTION_KEY so a database
 * dump alone does not yield usable authenticator secrets. GCM is authenticated,
 * so a tampered ciphertext fails to decrypt rather than producing garbage.
 *
 * Stored format is versioned so a future rotation or algorithm change can be
 * recognised on read:
 *
 *   v1:<iv base64url>:<auth tag base64url>:<ciphertext base64url>
 *
 * The version is also bound as additional authenticated data, so the prefix
 * cannot be silently swapped between formats.
 */

const KEY_ENV = "AUTH_TOTP_ENCRYPTION_KEY"
const FORMAT_VERSION = "v1"
const AAD_LABEL = "bikry:auth:totp"
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

export function totpEncryptionKeyConfigured(): boolean {
  return Boolean(process.env[KEY_ENV]?.trim())
}

function decodeKey(raw: string): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex")
  }

  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) {
    const encoding =
      raw.includes("-") || raw.includes("_") ? "base64url" : "base64"

    return Buffer.from(raw, encoding)
  }

  throw new Error(
    `${KEY_ENV} is not valid base64 or hex. Expected ${KEY_BYTES} bytes.`
  )
}

function loadKey(): Buffer {
  const raw = process.env[KEY_ENV]?.trim()

  if (!raw) {
    throw new Error(
      `${KEY_ENV} is not set. TOTP secret encryption is unavailable.`
    )
  }

  const key = decodeKey(raw)

  if (key.length !== KEY_BYTES) {
    throw new Error(`${KEY_ENV} must decode to ${KEY_BYTES} bytes.`)
  }

  return key
}

function aadFor(version: string): Buffer {
  return Buffer.from(`${AAD_LABEL}:${version}`, "utf8")
}

export function encryptTotpSecret(plaintext: string): string {
  const key = loadKey()
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  })

  cipher.setAAD(aadFor(FORMAT_VERSION))

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ])
  const tag = cipher.getAuthTag()

  return [
    FORMAT_VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":")
}

export function decryptTotpSecret(payload: string): string {
  const parts = payload.split(":")

  if (parts.length !== 4) {
    throw new Error("Stored TOTP secret is malformed.")
  }

  const [version, ivPart, tagPart, ciphertextPart] = parts

  if (version !== FORMAT_VERSION) {
    throw new Error(`Unsupported TOTP secret format version: ${version}.`)
  }

  const iv = Buffer.from(ivPart, "base64url")
  const tag = Buffer.from(tagPart, "base64url")
  const ciphertext = Buffer.from(ciphertextPart, "base64url")

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Stored TOTP secret is malformed.")
  }

  const key = loadKey()
  const decipher = createDecipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  })

  decipher.setAAD(aadFor(version))
  decipher.setAuthTag(tag)

  try {
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8")
  } catch {
    // Do not echo key material or ciphertext in the error.
    throw new Error("Stored TOTP secret could not be decrypted.")
  }
}
