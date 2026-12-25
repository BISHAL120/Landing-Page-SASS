import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

/**
 * AES-256-GCM at-rest encryption for seller-supplied courier API credentials.
 *
 * A Steadfast Api-Key / Secret-Key pair can book parcels and query the
 * merchant's balance, so neither value may be stored in the clear. The key lives
 * in COURIER_ENCRYPTION_KEY (an application secret), never in the database.
 *
 * Stored format is versioned:
 *
 *   v1:<iv base64url>:<tag base64url>:<ciphertext base64url>
 *
 * The version, workspace id, store id and provider are bound as additional
 * authenticated data, so ciphertext cannot be replayed into another store's or
 * tenant's row even by someone with write access to the table.
 *
 * Rotation: rotating COURIER_ENCRYPTION_KEY makes stored rows undecryptable
 * until they are re-encrypted with the new key; the dashboard surfaces that as
 * a loud configuration error rather than silently degrading.
 */

const KEY_ENV = "COURIER_ENCRYPTION_KEY"
const FORMAT_VERSION = "v1"
const AAD_LABEL = "bikry:courier:credentials"
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

export type CourierSecretScope = {
  workspaceId: string
  storeId: string
  provider: string
}

export function courierEncryptionKeyConfigured(): boolean {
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
      `${KEY_ENV} is not set. Courier credential encryption is unavailable.`
    )
  }

  const key = decodeKey(raw)

  if (key.length !== KEY_BYTES) {
    throw new Error(`${KEY_ENV} must decode to ${KEY_BYTES} bytes.`)
  }

  return key
}

function aadFor(version: string, scope: CourierSecretScope): Buffer {
  if (!scope.workspaceId || !scope.storeId || !scope.provider) {
    throw new Error(
      "Workspace, store and provider are required to bind courier credentials."
    )
  }

  return Buffer.from(
    `${AAD_LABEL}:${version}:${scope.workspaceId}:${scope.storeId}:${scope.provider}`,
    "utf8"
  )
}

export function encryptCourierSecret(
  plaintext: string,
  scope: CourierSecretScope
): string {
  if (!plaintext) {
    throw new Error("A courier credential value is required.")
  }

  const key = loadKey()
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  })

  cipher.setAAD(aadFor(FORMAT_VERSION, scope))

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

export function decryptCourierSecret(
  payload: string,
  scope: CourierSecretScope
): string {
  const parts = payload.split(":")

  if (parts.length !== 4) {
    throw new Error("Stored courier credential is malformed.")
  }

  const [version, ivPart, tagPart, ciphertextPart] = parts

  if (version !== FORMAT_VERSION) {
    throw new Error(`Unsupported courier credential format version: ${version}.`)
  }

  const iv = Buffer.from(ivPart, "base64url")
  const tag = Buffer.from(tagPart, "base64url")
  const ciphertext = Buffer.from(ciphertextPart, "base64url")

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Stored courier credential is malformed.")
  }

  const key = loadKey()
  const decipher = createDecipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  })

  decipher.setAAD(aadFor(version, scope))
  decipher.setAuthTag(tag)

  try {
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8")
  } catch {
    throw new Error("Stored courier credential could not be decrypted.")
  }
}
