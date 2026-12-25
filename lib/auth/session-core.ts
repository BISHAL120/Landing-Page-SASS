import type { AuthUser, AuthStore } from "./service"
import {
  validateFullSession,
  validateSession,
  type SessionRecord,
} from "./sessions"

/**
 * Pure session/MFA decision logic.
 *
 * The Next.js request layer (cookies, redirect) lives in session.ts. Keeping
 * the decisions here means the security-relevant branches - a partial session
 * must not authenticate, a suspended account is stopped before 2FA, MFA reads
 * fail closed - are unit-testable without a Next.js request context or a
 * database.
 */

export type SessionUser = {
  id: string
  email: string | null
}

export type MfaFactor = {
  id: string
  name: string
  status: string
  createdAt: string
}

export type MfaState = {
  currentLevel: string | null
  nextLevel: string | null
  hasVerifiedFactor: boolean
  factors: MfaFactor[]
}

export type ApiUserResult =
  | { ok: true; user: SessionUser }
  | { ok: false; reason: "unauthenticated" | "suspended" | "mfa_required" }

export type SessionResolution =
  | { status: "none" }
  | { status: "pending_mfa"; userId: string; session: SessionRecord }
  | {
      status: "authenticated"
      user: SessionUser
      session: SessionRecord
    }

export type MfaFactorRow = {
  id: string
  userId: string
  verifiedAt: Date | null
  createdAt: Date
}

function toSessionUser(user: AuthUser): SessionUser {
  return { id: user.id, email: user.email }
}

/**
 * Resolves a session token into the three states the guards care about.
 *
 * `validateSession` (not full) is used so a password-only session with a
 * pending TOTP challenge can be recognised and sent to the challenge, while
 * still never being returned as `authenticated`. `getCurrentUser` only ever
 * accepts the `authenticated` state.
 */
export async function resolveSessionState(
  store: AuthStore,
  token: string | null | undefined,
  now: Date = new Date()
): Promise<SessionResolution> {
  if (!token) {
    return { status: "none" }
  }

  const validated = await validateSession(store, token, { now })

  if (!validated.ok) {
    return { status: "none" }
  }

  if (validated.session.pendingTotp) {
    return {
      status: "pending_mfa",
      userId: validated.session.userId,
      session: validated.session,
    }
  }

  const user = await store.findUserById(validated.session.userId)

  if (!user) {
    return { status: "none" }
  }

  return {
    status: "authenticated",
    user: toSessionUser(user),
    session: validated.session,
  }
}

/** The full-session-only view used by getCurrentUser. */
export async function resolveSessionUser(
  store: AuthStore,
  token: string | null | undefined,
  now: Date = new Date()
): Promise<SessionUser | null> {
  if (!token) {
    return null
  }

  const validated = await validateFullSession(store, token, { now })

  if (!validated.ok) {
    return null
  }

  const user = await store.findUserById(validated.session.userId)

  return user ? toSessionUser(user) : null
}

export function hasVerifiedFactor(
  factors: readonly MfaFactorRow[]
): boolean {
  return factors.some((factor) => factor.verifiedAt !== null)
}

export function earliestVerifiedFactorAt(
  factors: readonly MfaFactorRow[]
): Date | null {
  let earliest: Date | null = null

  for (const factor of factors) {
    if (factor.verifiedAt === null) continue

    if (earliest === null || factor.verifiedAt.getTime() < earliest.getTime()) {
      earliest = factor.verifiedAt
    }
  }

  return earliest
}

/**
 * True when this session may act as fully authenticated for the account.
 *
 * A session created before the account's current factor existed never passed
 * a TOTP challenge for it, so its `pending_totp` flag is stale. Comparing
 * session creation with the earliest verified factor closes that gap without
 * adding a column: login after the factor, completing a challenge, and
 * enrollment rotation all create a session at or after the factor timestamp.
 */
export function sessionHasFullAssurance(
  session: Pick<SessionRecord, "pendingTotp" | "createdAt">,
  factors: readonly MfaFactorRow[]
): boolean {
  // A pending session is never full, even if the factor it was waiting for
  // was since removed - the password-only token must not gain access just
  // because the challenge became impossible.
  if (session.pendingTotp) {
    return false
  }

  const verifiedAt = earliestVerifiedFactorAt(factors)

  if (verifiedAt === null) {
    return true
  }

  return session.createdAt.getTime() >= verifiedAt.getTime()
}

export function buildMfaState(input: {
  session: SessionRecord | null
  factors: readonly MfaFactorRow[]
}): MfaState {
  if (!input.session) {
    return {
      currentLevel: null,
      nextLevel: null,
      hasVerifiedFactor: false,
      factors: [],
    }
  }

  const hasFactor = hasVerifiedFactor(input.factors)

  // With no verified factor there is nothing to step up to, so a password-only
  // session is aal1 and nextLevel is also aal1 (the operator guard asks such a
  // user to enrol rather than sending them to a challenge they cannot pass).
  const fullAssurance = sessionHasFullAssurance(input.session, input.factors)
  const currentLevel = !hasFactor ? "aal1" : fullAssurance ? "aal2" : "aal1"

  return {
    currentLevel,
    nextLevel: hasFactor ? "aal2" : "aal1",
    hasVerifiedFactor: hasFactor,
    factors: input.factors.map((factor) => ({
      id: factor.id,
      name: `Authenticator ${factor.createdAt.toISOString().slice(0, 10)}`,
      status: factor.verifiedAt !== null ? "verified" : "unverified",
      createdAt: factor.createdAt.toISOString(),
    })),
  }
}

export function evaluateMfaStepUp(input: {
  hasSession: boolean
  hasVerifiedFactor: boolean
  fullAssurance: boolean
  factorsReadFailed?: boolean
}): boolean {
  if (!input.hasSession) {
    return false
  }

  // Fail closed: a session exists, so we must not let it through merely
  // because we could not read whether the account owes a second factor.
  if (input.factorsReadFailed) {
    return true
  }

  return input.hasVerifiedFactor && !input.fullAssurance
}

export function evaluateApiUser(input: {
  resolution: SessionResolution
  suspended: boolean
  mfaStepUpRequired: boolean
}): ApiUserResult {
  if (input.resolution.status === "none") {
    return { ok: false, reason: "unauthenticated" }
  }

  if (input.suspended) {
    return { ok: false, reason: "suspended" }
  }

  if (input.resolution.status === "pending_mfa" || input.mfaStepUpRequired) {
    return { ok: false, reason: "mfa_required" }
  }

  return { ok: true, user: input.resolution.user }
}

/**
 * Suspended-state evaluation for the profile/user read.
 *
 * `readFailed` keeps the documented fail-open behaviour: a transient read
 * failure is not evidence of suspension, and locking every merchant out over
 * one is worse than the database predicates continuing to deny them data.
 */
export function evaluateSuspendedRead(input: {
  readFailed: boolean
  status: string | null | undefined
}): boolean {
  if (input.readFailed) {
    return false
  }

  return input.status === "SUSPENDED"
}
