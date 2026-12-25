import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

/**
 * AES-256-GCM at-rest encryption for isolated tenant database connection
 * strings.
 *
 * A Neon connection string contains the tenant database password. Encrypting it
 * before it reaches `tenant_databases.connection_string_encrypted` means a
 * control-plane dump alone does not yield a usable credential. GCM is
 * authenticated, so tampering fails closed.
 *
 * Stored format is versioned:
 *
 *   v1:<iv base64url>:<tag base64url>:<ciphertext base64url>
 *
 * The format version AND the owning workspace id are bound as additional
 * authenticated data, so ciphertext cannot be replayed into another tenant's
 * row even by someone with write access to the control-plane table.
 *
 * Key rotation: add a new version prefix and decrypt path, encrypt every row
 * with the new key, then retire the old key. Until then, rotating
 * TENANT_DB_ENCRYPTION_KEY makes existing encrypted rows undecryptable; keep a
 * previous-key decrypt path or re-encrypt rows before swapping the secret.
 * Never log the key, plaintext connection string, or ciphertext.
 */

const KEY_ENV = "TENANT_DB_ENCRYPTION_KEY"
const FORMAT_VERSION = "v1"
const AAD_LABEL = "bikry:tenant:db-connection"
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

export function tenantDbEncryptionKeyConfigured(): boolean {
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
      `${KEY_ENV} is not set. Tenant database credential encryption is unavailable.`
    )
  }

  const key = decodeKey(raw)

  if (key.length !== KEY_BYTES) {
    throw new Error(`${KEY_ENV} must decode to ${KEY_BYTES} bytes.`)
  }

  return key
}

function aadFor(version: string, workspaceId: string): Buffer {
  if (!workspaceId) {
    throw new Error("A workspace id is required to bind tenant credentials.")
  }

  return Buffer.from(`${AAD_LABEL}:${version}:${workspaceId}`, "utf8")
}

export function encryptTenantConnectionString(
  plaintext: string,
  workspaceId: string
): string {
  if (!plaintext || !workspaceId) {
    throw new Error("A connection string and workspace id are required.")
  }

  const key = loadKey()
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  })

  cipher.setAAD(aadFor(FORMAT_VERSION, workspaceId))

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

export function decryptTenantConnectionString(
  payload: string,
  workspaceId: string
): string {
  const parts = payload.split(":")

  if (parts.length !== 4) {
    throw new Error("Stored tenant connection string is malformed.")
  }

  const [version, ivPart, tagPart, ciphertextPart] = parts

  if (version !== FORMAT_VERSION) {
    throw new Error(
      `Unsupported tenant connection string format version: ${version}.`
    )
  }

  const iv = Buffer.from(ivPart, "base64url")
  const tag = Buffer.from(tagPart, "base64url")
  const ciphertext = Buffer.from(ciphertextPart, "base64url")

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Stored tenant connection string is malformed.")
  }

  const key = loadKey()
  const decipher = createDecipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  })

  decipher.setAAD(aadFor(version, workspaceId))
  decipher.setAuthTag(tag)

  try {
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8")
  } catch {
    throw new Error("Stored tenant connection string could not be decrypted.")
  }
}
