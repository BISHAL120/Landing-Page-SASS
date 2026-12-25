import { enforceLoginRateLimit } from "./rate-limit"
import {
  MFA_REQUIRED_MESSAGE,
  RATE_LIMITED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  type AuthFailure,
  type AuthStore,
} from "./service"
import type { MfaStore } from "./mfa-store"
import {
  decryptTotpSecret as defaultDecryptTotpSecret,
  encryptTotpSecret as defaultEncryptTotpSecret,
} from "./secret-box"
import { validateFullSession } from "./sessions"
import {
  buildTotpUri,
  generateTotpSecret,
  verifyTotp,
  type TotpReplayGuard,
} from "./totp"
import { encodeQrDataUri } from "./qr"

export type AuthActionStore = AuthStore & MfaStore

export type MfaDeps = {
  store: AuthActionStore
  now?: () => Date
  decryptTotpSecret?: (payload: string) => string
  encryptTotpSecret?: (secret: string) => string
  totpWindow?: number
  totpDigits?: number
  totpPeriod?: number
  encodeQr?: (uri: string) => string
}

const MFA_FAILURE_LIMIT = 5
const MFA_FAILURE_WINDOW_MS = 15 * 60 * 1000
const MFA_LOCKOUT_MS = 15 * 60 * 1000

export const INVALID_ENROLLMENT_CODE_MESSAGE =
  "That code is not valid. Check your authenticator app and try again."
export const MFA_RATE_LIMITED_MESSAGE =
  "Too many incorrect codes. Wait 15 minutes and try again."
export const FACTOR_UNAVAILABLE_MESSAGE =
  "That authenticator is no longer available. Start again."

function failure(code: AuthFailure["code"], error: string): AuthFailure {
  return { ok: false, code, error }
}

function sessionFailure(
  reason: "missing" | "expired" | "revoked" | "pending_totp"
): AuthFailure {
  if (reason === "pending_totp") {
    return failure("mfa_required", MFA_REQUIRED_MESSAGE)
  }

  return failure("session_expired", SESSION_EXPIRED_MESSAGE)
}

function mfaRateLimitKey(userId: string): string {
  // Attempt records are keyed by a text column, not a FK; a synthetic key keeps
  // the MFA budget independent of the login streak for the same account.
  return `mfa:${userId}`
}

async function checkMfaRateLimit(
  store: AuthActionStore,
  userId: string,
  at: Date
) {
  return enforceLoginRateLimit(
    (query) => store.listLoginAttempts(query),
    {
      emailLower: mfaRateLimitKey(userId),
      ip: null,
      now: at,
      policy: {
        windowMs: MFA_FAILURE_WINDOW_MS,
        emailFailureLimit: MFA_FAILURE_LIMIT,
        ipFailureLimit: Number.MAX_SAFE_INTEGER,
        baseLockoutMs: MFA_LOCKOUT_MS,
        maxLockoutMs: MFA_LOCKOUT_MS,
      },
    }
  )
}

async function recordMfaAttempt(
  store: AuthActionStore,
  userId: string,
  success: boolean,
  at: Date
): Promise<void> {
  await store.recordLoginAttempt({
    emailLower: mfaRateLimitKey(userId),
    ip: null,
    success,
    createdAt: at,
  })
}

export type EnrollTotpResult =
  | { ok: true; factorId: string; secret: string; uri: string; qrCode: string }
  | AuthFailure

export async function enrollTotp(
  deps: MfaDeps,
  input: { token: string | null; now?: Date }
): Promise<EnrollTotpResult> {
  const now = input.now ?? deps.now?.() ?? new Date()
  const store = deps.store
  const validated = await validateFullSession(store, input.token ?? "", {
    now,
  })

  if (!validated.ok) {
    return sessionFailure(validated.reason)
  }

  const user = await store.findUserById(validated.session.userId)

  if (!user) {
    return sessionFailure("missing")
  }

  // Abandoned enrollments must not pile up; clear any unverified draft.
  await store.deleteUnverifiedTotpFactors(user.id)

  const secret = generateTotpSecret()
  const encrypt = deps.encryptTotpSecret ?? defaultEncryptTotpSecret
  const factor = await store.createTotpFactor({
    userId: user.id,
    secretEncrypted: encrypt(secret),
    createdAt: now,
  })

  const uri = buildTotpUri({
    secret,
    accountName: user.email,
  })

  let qrCode = ""

  try {
    qrCode = (deps.encodeQr ?? encodeQrDataUri)(uri)
  } catch {
    // The secret is still shown as text; a QR rendering failure must not block
    // enrolment.
    qrCode = ""
  }

  return { ok: true, factorId: factor.id, secret, uri, qrCode }
}

export type VerifyEnrollmentResult =
  | { ok: true; factorId: string }
  | AuthFailure

export async function verifyTotpEnrollment(
  deps: MfaDeps,
  input: {
    token: string | null
    factorId: string
    code: string
    now?: Date
  }
): Promise<VerifyEnrollmentResult> {
  const now = input.now ?? deps.now?.() ?? new Date()
  const store = deps.store
  const validated = await validateFullSession(store, input.token ?? "", {
    now,
  })

  if (!validated.ok) {
    return sessionFailure(validated.reason)
  }

  const user = await store.findUserById(validated.session.userId)

  if (!user) {
    return sessionFailure("missing")
  }

  const decision = await checkMfaRateLimit(store, user.id, now)

  if (!decision.allowed) {
    return failure(
      "rate_limited",
      decision.retryAfterMs > 0
        ? MFA_RATE_LIMITED_MESSAGE
        : RATE_LIMITED_MESSAGE
    )
  }

  const factorId = input.factorId.trim()

  if (factorId.length === 0) {
    return failure("invalid_input", FACTOR_UNAVAILABLE_MESSAGE)
  }

  // Ownership is part of the query: a factor id from the browser can only ever
  // name one of this session's own factors.
  const factor = await store.findTotpFactorById(user.id, factorId)

  if (!factor || factor.verifiedAt !== null) {
    return failure("invalid_input", FACTOR_UNAVAILABLE_MESSAGE)
  }

  let secret: string

  try {
    secret = (deps.decryptTotpSecret ?? defaultDecryptTotpSecret)(
      factor.secretEncrypted
    )
  } catch {
    await recordMfaAttempt(store, user.id, false, now)
    return failure("invalid_code", INVALID_ENROLLMENT_CODE_MESSAGE)
  }

  const replayGuard: TotpReplayGuard = {
    getLastUsedStep: () => store.getTotpLastUsedStep(factor.id),
    setLastUsedStep: (step) => store.setTotpLastUsedStep(factor.id, step),
  }

  const verified = await verifyTotp(secret, input.code, {
    at: now,
    window: deps.totpWindow ?? 1,
    digits: deps.totpDigits ?? 6,
    period: deps.totpPeriod ?? 30,
    replayGuard,
  })

  if (!verified.ok) {
    await recordMfaAttempt(store, user.id, false, now)
    return failure("invalid_code", INVALID_ENROLLMENT_CODE_MESSAGE)
  }

  const marked = await store.markTotpFactorVerified(
    user.id,
    factor.id,
    now
  )

  if (!marked) {
    await recordMfaAttempt(store, user.id, false, now)
    return failure("invalid_input", FACTOR_UNAVAILABLE_MESSAGE)
  }

  await recordMfaAttempt(store, user.id, true, now)
  return { ok: true, factorId: factor.id }
}

export type RemoveFactorResult = { ok: true } | AuthFailure

export async function removeTotpFactor(
  deps: MfaDeps,
  input: { token: string | null; factorId: string; now?: Date }
): Promise<RemoveFactorResult> {
  const now = input.now ?? deps.now?.() ?? new Date()
  const store = deps.store
  const validated = await validateFullSession(store, input.token ?? "", {
    now,
  })

  if (!validated.ok) {
    return sessionFailure(validated.reason)
  }

  const factorId = input.factorId.trim()

  if (factorId.length === 0) {
    return failure("invalid_input", FACTOR_UNAVAILABLE_MESSAGE)
  }

  const deleted = await store.deleteTotpFactor(
    validated.session.userId,
    factorId
  )

  if (!deleted) {
    return failure("invalid_input", FACTOR_UNAVAILABLE_MESSAGE)
  }

  return { ok: true }
}
