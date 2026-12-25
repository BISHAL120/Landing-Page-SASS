import { decryptCourierSecret } from "./crypto"
import type { CourierCredentials, CourierProviderKey } from "./types"

export type CourierCredentialField = "apiKey" | "secretKey" | "username" | "password"

export type CourierCredentialInput = Partial<
  Record<CourierCredentialField, string | null | undefined>
>

export type CourierCredentialCiphertexts = {
  apiKeyCiphertext: string | null
  secretKeyCiphertext: string | null
  usernameCiphertext: string | null
  passwordCiphertext: string | null
}

/**
 * Which fields each provider's auth flow needs.
 *
 * Steadfast: static Api-Key + Secret-Key headers.
 * Pathao: client id/secret + merchant username/password for the token exchange.
 * RedX: a single API-ACCESS-TOKEN header.
 */
export const REQUIRED_CREDENTIAL_FIELDS: Record<
  CourierProviderKey,
  readonly CourierCredentialField[]
> = {
  STEADFAST: ["apiKey", "secretKey"],
  PATHAO: ["apiKey", "secretKey", "username", "password"],
  REDX: ["apiKey"],
}

export const CREDENTIAL_FIELD_LABELS: Record<
  CourierProviderKey,
  Partial<Record<CourierCredentialField, string>>
> = {
  STEADFAST: { apiKey: "API key", secretKey: "secret key" },
  PATHAO: {
    apiKey: "client id",
    secretKey: "client secret",
    username: "username",
    password: "password",
  },
  REDX: { apiKey: "API access token" },
}

const CIPHERTEXT_FIELD: Record<CourierCredentialField, keyof CourierCredentialCiphertexts> = {
  apiKey: "apiKeyCiphertext",
  secretKey: "secretKeyCiphertext",
  username: "usernameCiphertext",
  password: "passwordCiphertext",
}

export function missingCredentialFields(
  provider: CourierProviderKey,
  input: CourierCredentialInput
): CourierCredentialField[] {
  return REQUIRED_CREDENTIAL_FIELDS[provider].filter((field) => {
    const value = input[field]
    return typeof value !== "string" || value.trim().length === 0
  })
}

export function missingCiphertextFields(
  provider: CourierProviderKey,
  input: CourierCredentialCiphertexts
): CourierCredentialField[] {
  return REQUIRED_CREDENTIAL_FIELDS[provider].filter(
    (field) => !input[CIPHERTEXT_FIELD[field]]
  )
}

/**
 * Pathao and RedX book against a numeric pickup store id from the merchant
 * panel; Steadfast treats it as optional. Returns a seller-facing problem
 * message, or null when the pickup store id is usable. Checked before a
 * booking row is reserved (and when enabling in settings) so a missing id
 * fails as NOT_CONFIGURED instead of a retryable provider failure.
 */
export function courierPickupStoreProblem(
  provider: CourierProviderKey,
  providerName: string,
  pickupStoreId: string | null | undefined
): string | null {
  if (provider === "STEADFAST") return null

  const value = pickupStoreId?.trim() ?? ""
  if (!value) {
    return `Add the numeric ${providerName} pickup store id in the store's courier settings before booking.`
  }
  if (!/^\d+$/.test(value)) {
    return `The ${providerName} pickup store id must be numeric. Fix it in the store's courier settings.`
  }
  return null
}

export function credentialFieldsMessage(
  provider: CourierProviderKey,
  missing: readonly CourierCredentialField[]
): string {
  const labels = CREDENTIAL_FIELD_LABELS[provider]
  const names = missing.map((field) => labels[field] ?? field)
  return names.join(", ")
}

export function decryptCourierCredentials(input: {
  provider: CourierProviderKey
  workspaceId: string
  storeId: string
  ciphertexts: CourierCredentialCiphertexts
}): CourierCredentials {
  const missing = missingCiphertextFields(input.provider, input.ciphertexts)

  if (missing.length > 0) {
    throw new Error(
      `Courier credentials are incomplete: ${credentialFieldsMessage(input.provider, missing)}.`
    )
  }

  const scope = {
    workspaceId: input.workspaceId,
    storeId: input.storeId,
    provider: input.provider,
  }

  const read = (value: string | null): string =>
    value ? decryptCourierSecret(value, scope) : ""

  const credentials: CourierCredentials = {
    apiKey: read(input.ciphertexts.apiKeyCiphertext),
    secretKey: read(input.ciphertexts.secretKeyCiphertext),
  }

  if (input.ciphertexts.usernameCiphertext) {
    credentials.username = read(input.ciphertexts.usernameCiphertext)
  }

  if (input.ciphertexts.passwordCiphertext) {
    credentials.password = read(input.ciphertexts.passwordCiphertext)
  }

  return credentials
}
