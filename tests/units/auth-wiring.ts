/**
 * Phase B2 auth wiring: session decisions and server-action flows.
 *
 * Pure/mocked - no Postgres, no Next request context, no network. The
 * "actions layer" here is lib/auth/action-core.ts (what actions.ts calls inside
 * a service transaction); the Next cookie/header wrapper itself is documented
 * as runtime-only and is verified by typecheck/build rather than executed here.
 *
 * Covers: partial-session rejection at the requireApiUser decision, tampered /
 * expired / revoked cookies, login and 2FA rotation, action-layer reset-token
 * reuse + expiry, generic lockout copy, 2FA bypass attempts (skipping the
 * challenge, replay, recovery-code reuse), factor/invitation privilege
 * escalation and enumeration-safe action responses.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import {
  classifySessionCookie,
  isSessionTokenFormatValid,
} from "../../lib/auth/cookies.ts"
import {
  acceptInvitationForUser,
  actionErrorFromFailure,
  declineInvitationForUser,
  enrollMfaAction,
  highestInvitationRole,
  normalizeClientIp,
  removeMfaFactorAction,
  requestPasswordResetAction,
  resendVerificationEmailAction,
  signInAction,
  signOutAction,
  signUpAction,
  updatePasswordAction,
  validateResetTokenAction,
  verifyEmailLinkAction,
  verifyEnrollmentAction,
  verifyMfaAction,
  type AuthActionDeps,
  type InvitationGateway,
  type InvitationRecord,
} from "../../lib/auth/action-core.ts"
import {
  buildMfaState,
  evaluateApiUser,
  evaluateMfaStepUp,
  evaluateSuspendedRead,
  resolveSessionState,
  resolveSessionUser,
  sessionHasFullAssurance,
  type MfaFactorRow,
} from "../../lib/auth/session-core.ts"
import {
  RATE_LIMITED_MESSAGE,
  INVALID_CREDENTIALS_MESSAGE,
  type AuthStore,
  type AuthTokenRecord,
  type AuthUser,
  type TotpFactorRecord,
} from "../../lib/auth/service.ts"
import {
  validateFullSession,
  type SessionRecord,
} from "../../lib/auth/sessions.ts"
import type { MfaStore } from "../../lib/auth/mfa-store.ts"
import type { LoginAttemptRecord, ListLoginAttemptsQuery } from "../../lib/auth/rate-limit.ts"
import { generateToken, hashToken } from "../../lib/auth/tokens.ts"
import {
  consumeRecoveryCode,
  generateRecoveryCodes,
  generateTotp,
  hashRecoveryCode,
  type StoredRecoveryCode,
} from "../../lib/auth/totp.ts"
import { encodeQrDataUri } from "../../lib/auth/qr.ts"
import {
  authEmailLogLine,
  type AuthEmailMessage,
  type AuthEmailResult,
} from "../../lib/auth/email.ts"

const { check, finish } = createChecker()

// ---------------------------------------------------------------------------
// Composite fake store (AuthStore + MfaStore), in-memory
// ---------------------------------------------------------------------------

class FakeWiringStore implements AuthStore, MfaStore {
  users = new Map<string, AuthUser>()
  profiles = new Map<
    string,
    { id: string; email: string; fullName: string | null; phone: string | null }
  >()
  tokens = new Map<string, AuthTokenRecord>()
  sessions = new Map<string, SessionRecord>()
  attempts: LoginAttemptRecord[] = []
  factors = new Map<string, TotpFactorRecord>()
  private sequence = 0

  private nextId(prefix: string): string {
    this.sequence += 1
    return `${prefix}-${this.sequence}`
  }

  async findUserByEmail(emailLower: string): Promise<AuthUser | null> {
    for (const user of this.users.values()) {
      if (user.email.toLowerCase() === emailLower.toLowerCase()) {
        return { ...user }
      }
    }
    return null
  }

  async findUserById(userId: string): Promise<AuthUser | null> {
    const user = this.users.get(userId)
    return user ? { ...user } : null
  }

  async createUser(input: {
    email: string
    passwordHash: string
    fullName?: string | null
    phone?: string | null
    createdAt: Date
  }): Promise<AuthUser | null> {
    for (const user of this.users.values()) {
      if (user.email.toLowerCase() === input.email.toLowerCase()) {
        return null
      }
    }

    const id = this.nextId("user")
    const user: AuthUser = {
      id,
      email: input.email,
      passwordHash: input.passwordHash,
      emailVerifiedAt: null,
      isPlatformAdmin: false,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    }
    this.users.set(id, user)
    this.profiles.set(id, {
      id,
      email: input.email,
      fullName: input.fullName ?? null,
      phone: input.phone ?? null,
    })
    return { ...user }
  }

  async updateUserPassword(
    userId: string,
    passwordHash: string,
    updatedAt: Date
  ): Promise<void> {
    const user = this.users.get(userId)
    if (user) {
      user.passwordHash = passwordHash
      user.updatedAt = updatedAt
    }
  }

  async markUserEmailVerified(userId: string, verifiedAt: Date): Promise<void> {
    const user = this.users.get(userId)
    if (user) {
      user.emailVerifiedAt = user.emailVerifiedAt ?? verifiedAt
      user.updatedAt = verifiedAt
    }
  }

  async insertAuthToken(input: {
    userId: string
    purpose: AuthTokenRecord["purpose"]
    tokenHash: string
    expiresAt: Date
    createdAt: Date
  }): Promise<AuthTokenRecord> {
    const record: AuthTokenRecord = {
      id: this.nextId("token"),
      userId: input.userId,
      purpose: input.purpose,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      usedAt: null,
      createdAt: input.createdAt,
    }
    this.tokens.set(record.id, record)
    return { ...record }
  }

  async findAuthTokenByHash(tokenHash: string): Promise<AuthTokenRecord | null> {
    for (const token of this.tokens.values()) {
      if (token.tokenHash === tokenHash) {
        return { ...token }
      }
    }
    return null
  }

  async markAuthTokenUsed(tokenId: string, usedAt: Date): Promise<boolean> {
    const token = this.tokens.get(tokenId)
    if (
      !token ||
      token.usedAt !== null ||
      token.expiresAt.getTime() <= usedAt.getTime()
    ) {
      return false
    }
    token.usedAt = usedAt
    return true
  }

  async listLoginAttempts(
    input: ListLoginAttemptsQuery
  ): Promise<LoginAttemptRecord[]> {
    return this.attempts
      .filter(
        (attempt) =>
          attempt.createdAt.getTime() >= input.since.getTime() &&
          (attempt.emailLower === input.emailLower ||
            (input.ip !== null && attempt.ip === input.ip))
      )
      .map((attempt) => ({ ...attempt }))
  }

  async recordLoginAttempt(attempt: LoginAttemptRecord): Promise<void> {
    this.attempts.push({ ...attempt })
  }

  async insertSession(input: {
    userId: string
    tokenHash: string
    createdAt: Date
    expiresAt: Date
    lastSeenAt: Date
    pendingTotp: boolean
    userAgent: string | null
    ip: string | null
  }): Promise<SessionRecord> {
    const session: SessionRecord = {
      id: this.nextId("session"),
      ...input,
      revokedAt: null,
    }
    this.sessions.set(session.id, session)
    return { ...session }
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash === tokenHash) {
        return { ...session }
      }
    }
    return null
  }

  async findSessionById(id: string): Promise<SessionRecord | null> {
    const session = this.sessions.get(id)
    return session ? { ...session } : null
  }

  async updateSessionLastSeen(sessionId: string, lastSeenAt: Date): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session) {
      session.lastSeenAt = lastSeenAt
    }
  }

  async revokeSessionById(sessionId: string, revokedAt: Date): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session || session.revokedAt !== null) {
      return false
    }
    session.revokedAt = revokedAt
    return true
  }

  async revokeSessionByTokenHash(
    tokenHash: string,
    revokedAt: Date
  ): Promise<boolean> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash === tokenHash && session.revokedAt === null) {
        session.revokedAt = revokedAt
        return true
      }
    }
    return false
  }

  async revokeAllSessionsForUser(
    userId: string,
    revokedAt: Date,
    exceptSessionId?: string
  ): Promise<number> {
    let count = 0
    for (const session of this.sessions.values()) {
      if (
        session.userId === userId &&
        session.revokedAt === null &&
        session.id !== exceptSessionId
      ) {
        session.revokedAt = revokedAt
        count += 1
      }
    }
    return count
  }

  async findVerifiedTotpFactor(userId: string): Promise<TotpFactorRecord | null> {
    for (const factor of this.factors.values()) {
      if (factor.userId === userId && factor.verifiedAt !== null) {
        return { ...factor }
      }
    }
    return null
  }

  async getTotpLastUsedStep(factorId: string): Promise<number | null> {
    const factor = this.factors.get(factorId)
    return factor ? factor.lastUsedStep : null
  }

  async setTotpLastUsedStep(factorId: string, step: number): Promise<void> {
    const factor = this.factors.get(factorId)
    if (factor) {
      factor.lastUsedStep =
        factor.lastUsedStep === null ? step : Math.max(factor.lastUsedStep, step)
    }
  }

  async listTotpFactors(userId: string): Promise<TotpFactorRecord[]> {
    return [...this.factors.values()]
      .filter((factor) => factor.userId === userId)
      .map((factor) => ({ ...factor }))
  }

  async createTotpFactor(input: {
    userId: string
    secretEncrypted: string
    createdAt: Date
  }): Promise<TotpFactorRecord> {
    const factor: TotpFactorRecord = {
      id: this.nextId("factor"),
      userId: input.userId,
      secretEncrypted: input.secretEncrypted,
      verifiedAt: null,
      lastUsedStep: null,
      createdAt: input.createdAt,
    }
    this.factors.set(factor.id, factor)
    return { ...factor }
  }

  async findTotpFactorById(
    userId: string,
    factorId: string
  ): Promise<TotpFactorRecord | null> {
    const factor = this.factors.get(factorId)
    return factor && factor.userId === userId ? { ...factor } : null
  }

  async markTotpFactorVerified(
    userId: string,
    factorId: string,
    verifiedAt: Date
  ): Promise<boolean> {
    const factor = this.factors.get(factorId)
    if (!factor || factor.userId !== userId || factor.verifiedAt !== null) {
      return false
    }
    factor.verifiedAt = verifiedAt
    return true
  }

  async deleteTotpFactor(userId: string, factorId: string): Promise<boolean> {
    const factor = this.factors.get(factorId)
    if (!factor || factor.userId !== userId) {
      return false
    }
    this.factors.delete(factorId)
    return true
  }

  async deleteUnverifiedTotpFactors(userId: string): Promise<number> {
    let count = 0
    for (const [id, factor] of this.factors) {
      if (factor.userId === userId && factor.verifiedAt === null) {
        this.factors.delete(id)
        count += 1
      }
    }
    return count
  }
}

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

function tokenFromEmailMessage(message: AuthEmailMessage): string | null {
  const match = message.text.match(/[?&]token=([A-Za-z0-9_-]+)/)
  return match ? match[1] : null
}

let seed = 0
function uniqueEmail(label: string): string {
  seed += 1
  return `${label}-${seed}@example.com`
}

const PASSWORD = "correct horse battery staple"
const NEXT_PASSWORD = "a completely new passphrase"

async function main() {
  const originalKey = process.env.AUTH_TOTP_ENCRYPTION_KEY
  const originalTtl = process.env.AUTH_SESSION_TTL_DAYS
  process.env.AUTH_TOTP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64")
  setEnv("AUTH_SESSION_TTL_DAYS", "7")

  try {
    const fastHash = async (password: string) => `hash:${password}`
    const fastVerify = async (password: string, hash: string) =>
      hash === `hash:${password}`

    const makeDeps = (
      store: FakeWiringStore,
      clock: { current: Date },
      options: {
        messages?: AuthEmailMessage[]
        emailSender?: (message: AuthEmailMessage) => Promise<AuthEmailResult>
        service?: Partial<AuthActionDeps["service"]>
      } = {}
    ): AuthActionDeps => ({
      store,
      now: () => clock.current,
      siteUrl: "https://app.example.test",
      emailSender:
        options.emailSender ??
        (async (message) => {
          options.messages?.push(message)
          return { ok: true }
        }),
      service: {
        hashPassword: fastHash,
        verifyPassword: fastVerify,
        verifyDummyPassword: async () => {},
        passwordNeedsRehash: () => false,
        ...options.service,
      },
    })

    // ---------------------------------------------------------------------
    // Cookie format helpers (pure)
    // ---------------------------------------------------------------------

    check(
      "session cookie classifier treats empty/absent as absent",
      classifySessionCookie(undefined) === "absent" &&
        classifySessionCookie(null) === "absent" &&
        classifySessionCookie("") === "absent"
    )
    check(
      "session cookie classifier accepts a generated opaque token",
      isSessionTokenFormatValid(generateToken()) &&
        classifySessionCookie(generateToken()) === "present"
    )
    check(
      "session cookie classifier flags tampered/oversized-short values as malformed",
      classifySessionCookie("short") === "malformed" &&
        classifySessionCookie(`${"a".repeat(42)}!`) === "malformed"
    )
    check(
      "client IP normalisation accepts literals and rejects garbage",
      normalizeClientIp("203.0.113.5") === "203.0.113.5" &&
        normalizeClientIp("203.0.113.5, 10.0.0.1") === "203.0.113.5" &&
        normalizeClientIp("not-an-ip") === null &&
        normalizeClientIp("1.2.3.4; drop table") === null
    )

    // ---------------------------------------------------------------------
    // Login, session validation, tampered / expired / revoked, rotation
    // ---------------------------------------------------------------------

    const store = new FakeWiringStore()
    const clock = { current: new Date("2026-04-01T09:00:00.000Z") }
    const messages: AuthEmailMessage[] = []
    const deps = makeDeps(store, clock, { messages })
    const email = uniqueEmail("alice")

    const signup = await signUpAction(deps, {
      fullName: "Alice Example",
      phone: "01712345678",
      email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      agreeToTerms: true,
    })

    check(
      "signUp succeeds uniformly and sends a verification link",
      signup.result.ok &&
        signup.email === email &&
        messages.length === 1 &&
        tokenFromEmailMessage(messages[0]) !== null
    )
    check(
      "signUpAction persists full name + normalised +880 phone into the profile row",
      store.profiles.size === 1 &&
        [...store.profiles.values()].some(
          (profile) =>
            profile.email === email &&
            profile.fullName === "Alice Example" &&
            profile.phone === "+8801712345678"
        ),
      [...store.profiles.values()]
    )

    const verifyToken = tokenFromEmailMessage(messages[0])!
    const verified = await verifyEmailLinkAction(deps, {
      token: verifyToken,
      ip: "203.0.113.5",
      userAgent: "unit-test",
    })

    check(
      "verify-email link creates a session and marks the address verified",
      verified.ok &&
        verified.requiresTotp === false &&
        store.users.size === 1 &&
        [...store.users.values()][0]?.emailVerifiedAt !== null,
      verified
    )

    const replayedVerify = await verifyEmailLinkAction(deps, {
      token: verifyToken,
    })
    check(
      "a verification link is single-use",
      !replayedVerify.ok,
      replayedVerify
    )

    const firstLogin = await signInAction(deps, {
      email,
      password: PASSWORD,
      rememberMe: true,
    })
    check(
      "signIn creates a full session token",
      firstLogin.result.ok &&
        !firstLogin.result.requiresMfa &&
        typeof firstLogin.token === "string",
      firstLogin
    )

    const fullToken = firstLogin.token!
    const resolved = await resolveSessionUser(store, fullToken, clock.current)
    check(
      "resolveSessionUser returns the account for a live full session",
      resolved !== null && resolved.email === email,
      resolved
    )

    check(
      "a tampered session token is rejected",
      (await resolveSessionUser(store, `${fullToken}x`, clock.current)) === null
    )

    const secondLogin = await signInAction(
      deps,
      { email, password: PASSWORD, rememberMe: true },
      { existingToken: fullToken }
    )
    const oldAfterSecond = await validateFullSession(store, fullToken, {
      now: clock.current,
    })
    check(
      "signing in again rotates the session and revokes the previous token",
      secondLogin.result.ok &&
        secondLogin.token !== fullToken &&
        !oldAfterSecond.ok &&
        oldAfterSecond.reason === "revoked",
      { secondLogin, oldAfterSecond }
    )

    const rotatedLoginToken = secondLogin.token!
    const revoked = await signOutAction(deps, rotatedLoginToken)
    const afterSignOut = await resolveSessionUser(
      store,
      rotatedLoginToken,
      clock.current
    )
    check(
      "signOut revokes the session so the cookie no longer authenticates",
      revoked.ok && revoked.revoked && afterSignOut === null,
      { revoked, afterSignOut }
    )

    const expiryFreshLogin = await signInAction(deps, {
      email,
      password: PASSWORD,
      rememberMe: false,
    })
    const expiryToken = expiryFreshLogin.token ?? ""
    const beforeExpiry = await resolveSessionUser(store, expiryToken, clock.current)
    clock.current = new Date(clock.current.getTime() + 8 * 24 * 60 * 60 * 1000)
    const expiredResolved = await resolveSessionUser(
      store,
      expiryToken,
      clock.current
    )
    check(
      "a live token authenticates and the same token is rejected after expiry",
      beforeExpiry !== null && expiredResolved === null,
      { beforeExpiry, expiredResolved }
    )
    clock.current = new Date("2026-04-01T09:00:00.000Z")

    // ---------------------------------------------------------------------
    // Enumeration-safe action responses
    // ---------------------------------------------------------------------

    const enumStore = new FakeWiringStore()
    const enumClock = { current: new Date("2026-04-02T10:00:00.000Z") }
    const enumMessages: AuthEmailMessage[] = []
    const enumDeps = makeDeps(enumStore, enumClock, {
      messages: enumMessages,
      service: {
        rateLimitPolicy: { emailFailureLimit: 50, ipFailureLimit: 200 },
      },
    })
    const knownEmail = uniqueEmail("known")
    await signUpAction(enumDeps, {
      fullName: "Known User",
      phone: "01712345678",
      email: knownEmail,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      agreeToTerms: true,
    })
    const messagesAfterSignup = enumMessages.length

    const duplicateSignup = await signUpAction(enumDeps, {
      fullName: "Known User",
      phone: "01712345678",
      email: knownEmail,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      agreeToTerms: true,
    })
    check(
      "duplicate signup is indistinguishable and sends no second email",
      duplicateSignup.result.ok &&
        JSON.stringify(duplicateSignup.result) ===
          JSON.stringify({ ok: true, data: null }) &&
        enumMessages.length === messagesAfterSignup
    )
    check(
      "duplicate signup does not error, duplicate or overwrite the profile row",
      enumStore.profiles.size === 1 &&
        [...enumStore.profiles.values()][0]?.fullName === "Known User",
      [...enumStore.profiles.values()]
    )

    const wrongPassword = await signInAction(enumDeps, {
      email: knownEmail,
      password: "definitely the wrong passphrase",
      rememberMe: false,
    })
    const unknownEmail = await signInAction(enumDeps, {
      email: uniqueEmail("nobody"),
      password: "definitely the wrong passphrase",
      rememberMe: false,
    })
    check(
      "wrong-password and unknown-email sign-in responses are identical",
      !wrongPassword.result.ok &&
        !unknownEmail.result.ok &&
        wrongPassword.result.error === INVALID_CREDENTIALS_MESSAGE &&
        JSON.stringify(wrongPassword.result) ===
          JSON.stringify(unknownEmail.result),
      { wrongPassword: wrongPassword.result, unknownEmail: unknownEmail.result }
    )

    const resetKnown = await requestPasswordResetAction(enumDeps, {
      email: knownEmail,
    })
    const resetUnknown = await requestPasswordResetAction(enumDeps, {
      email: uniqueEmail("missing"),
    })
    check(
      "password-reset request is uniform for known and unknown addresses",
      resetKnown.ok &&
        resetUnknown.ok &&
        JSON.stringify(resetKnown) === JSON.stringify(resetUnknown),
      { resetKnown, resetUnknown }
    )

    const resendKnown = await resendVerificationEmailAction(enumDeps, {
      email: knownEmail,
    })
    const resendUnknown = await resendVerificationEmailAction(enumDeps, {
      email: uniqueEmail("missing2"),
    })
    check(
      "resend-verification is uniform for known and unknown addresses",
      resendKnown.ok &&
        resendUnknown.ok &&
        JSON.stringify(resendKnown) === JSON.stringify(resendUnknown),
      { resendKnown, resendUnknown }
    )

    // Email failure logging must never contain a token or link.
    const warnLines: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnLines.push(args.map(String).join(" "))
    }
    try {
      const failDeps = makeDeps(enumStore, enumClock, {
        emailSender: async () => ({
          ok: false,
          error: "email_not_configured",
        }),
      })
      await requestPasswordResetAction(failDeps, { email: knownEmail })
    } finally {
      console.warn = originalWarn
    }
    check(
      "no-provider email fallback logs a safe line without token or link",
      warnLines.length > 0 &&
        warnLines.every(
          (line) =>
            !line.includes("http") &&
            !line.includes("token=") &&
            !line.includes("nobody") &&
            !line.includes("reset-")
        ) &&
        authEmailLogLine("verify", {
          ok: false,
          error: "email_not_configured",
        }).includes("not configured"),
      warnLines
    )

    // ---------------------------------------------------------------------
    // Rate-limit lockout surfaces generic copy
    // ---------------------------------------------------------------------

    const lockStore = new FakeWiringStore()
    const lockClock = { current: new Date("2026-04-03T10:00:00.000Z") }
    const lockDeps = makeDeps(lockStore, lockClock, {
      service: {
        rateLimitPolicy: {
          emailFailureLimit: 2,
          ipFailureLimit: 100,
          baseLockoutMs: 1_000,
          maxLockoutMs: 8_000,
        },
      },
    })
    const lockedEmail = uniqueEmail("locked")
    await signUpAction(lockDeps, {
      fullName: "Locked User",
      phone: "01712345678",
      email: lockedEmail,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      agreeToTerms: true,
    })
    await signInAction(lockDeps, {
      email: lockedEmail,
      password: "wrong password one",
      rememberMe: false,
    })
    await signInAction(lockDeps, {
      email: lockedEmail,
      password: "wrong password two",
      rememberMe: false,
    })
    const lockedOut = await signInAction(lockDeps, {
      email: lockedEmail,
      password: "wrong password three",
      rememberMe: false,
    })
    check(
      "rate-limit lockout returns the generic Too many attempts message",
      !lockedOut.result.ok &&
        lockedOut.result.error === RATE_LIMITED_MESSAGE &&
        lockedOut.result.error ===
          actionErrorFromFailure({
            ok: false,
            code: "rate_limited",
            error: "internal detail that must not leak",
          }),
      lockedOut.result
    )

    // ---------------------------------------------------------------------
    // Password reset through the action layer: reuse + expiry
    // ---------------------------------------------------------------------

    const resetStore = new FakeWiringStore()
    const resetClock = { current: new Date("2026-04-04T10:00:00.000Z") }
    const resetMessages: AuthEmailMessage[] = []
    const resetDeps = makeDeps(resetStore, resetClock, {
      messages: resetMessages,
      service: { passwordResetTtlMs: 30 * 60 * 1000 },
    })
    const resetEmail = uniqueEmail("reset")
    await signUpAction(resetDeps, {
      fullName: "Reset User",
      phone: "01712345678",
      email: resetEmail,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      agreeToTerms: true,
    })
    const [resetRequestMessage] = await (async () => {
      const before = resetMessages.length
      await requestPasswordResetAction(resetDeps, { email: resetEmail })
      return resetMessages.slice(before)
    })()
    const resetToken = tokenFromEmailMessage(resetRequestMessage)!
    const resetValidated = await validateResetTokenAction(resetDeps, resetToken)

    check(
      "reset email carries a token the callback can validate without consuming",
      resetValidated.ok &&
        resetValidated.expiresAt.getTime() > resetClock.current.getTime(),
      resetValidated
    )

    const changed = await updatePasswordAction(
      resetDeps,
      { password: NEXT_PASSWORD, confirmPassword: NEXT_PASSWORD },
      resetToken
    )
    const oldLogin = await signInAction(resetDeps, {
      email: resetEmail,
      password: PASSWORD,
      rememberMe: false,
    })
    const newLogin = await signInAction(resetDeps, {
      email: resetEmail,
      password: NEXT_PASSWORD,
      rememberMe: false,
    })
    check(
      "updatePassword changes the password through the action layer",
      changed.ok &&
        !oldLogin.result.ok &&
        newLogin.result.ok,
      { changed, oldLogin: oldLogin.result, newLogin: newLogin.result }
    )

    const reusedReset = await updatePasswordAction(
      resetDeps,
      { password: "yet another long passphrase", confirmPassword: "yet another long passphrase" },
      resetToken
    )
    check(
      "a reset token cannot be used twice through the action layer",
      !reusedReset.ok,
      reusedReset
    )

    const expiryStore = new FakeWiringStore()
    const expiryClock = { current: new Date("2026-04-05T10:00:00.000Z") }
    const expiryMessages: AuthEmailMessage[] = []
    const expiryDeps = makeDeps(expiryStore, expiryClock, {
      messages: expiryMessages,
      service: { passwordResetTtlMs: 1_000 },
    })
    const expiryEmail = uniqueEmail("reset-expiry")
    await signUpAction(expiryDeps, {
      fullName: "Expiry User",
      phone: "01712345678",
      email: expiryEmail,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      agreeToTerms: true,
    })
    await requestPasswordResetAction(expiryDeps, { email: expiryEmail })
    const expiredResetToken = tokenFromEmailMessage(
      expiryMessages[expiryMessages.length - 1]
    )!
    expiryClock.current = new Date(expiryClock.current.getTime() + 2_000)
    const expiredReset = await updatePasswordAction(
      expiryDeps,
      { password: NEXT_PASSWORD, confirmPassword: NEXT_PASSWORD },
      expiredResetToken
    )
    check(
      "an expired reset token is refused through the action layer",
      !expiredReset.ok,
      expiredReset
    )

    // ---------------------------------------------------------------------
    // 2FA: enrolment, partial session rejection, rotation, bypass attempts
    // ---------------------------------------------------------------------

    const mfaStore = new FakeWiringStore()
    const mfaClock = { current: new Date("2026-04-06T10:00:00.000Z") }
    const mfaMessages: AuthEmailMessage[] = []
    const mfaDeps = makeDeps(mfaStore, mfaClock, { messages: mfaMessages })
    const mfaEmail = uniqueEmail("mfa")
    await signUpAction(mfaDeps, {
      fullName: "MFA User",
      phone: "01712345678",
      email: mfaEmail,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      agreeToTerms: true,
    })
    const mfaLogin = await signInAction(mfaDeps, {
      email: mfaEmail,
      password: PASSWORD,
      rememberMe: false,
    })
    const mfaFullToken = mfaLogin.token!

    const enrolled = await enrollMfaAction(mfaDeps, mfaFullToken)
    check(
      "enrollMfa returns the factor id, secret and a QR data URI",
      enrolled.ok &&
        typeof enrolled.data.factorId === "string" &&
        enrolled.data.secret.length >= 16 &&
        enrolled.data.qrCode.startsWith("data:image/svg+xml"),
      enrolled
    )
    const enrollmentFactorId = enrolled.ok ? enrolled.data.factorId : ""
    const enrollmentSecret = enrolled.ok ? enrolled.data.secret : ""
    const enrollmentCode = generateTotp(enrollmentSecret, {
      at: mfaClock.current,
    })

    const mfaUser = [...mfaStore.users.values()][0]
    const bobEmail = uniqueEmail("bob")
    await signUpAction(mfaDeps, {
      fullName: "Bob User",
      phone: "01712345678",
      email: bobEmail,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      agreeToTerms: true,
    })
    const bobLogin = await signInAction(mfaDeps, {
      email: bobEmail,
      password: PASSWORD,
      rememberMe: false,
    })
    const bobToken = bobLogin.token!
    const bobUser = [...mfaStore.users.values()].find(
      (user) => user.email === bobEmail
    )!

    const foreignEnrollment = await verifyEnrollmentAction(
      mfaDeps,
      bobToken,
      { factorId: enrollmentFactorId, code: enrollmentCode }
    )
    check(
      "another user cannot verify someone else's pending factor",
      !foreignEnrollment.result.ok &&
        mfaStore.factors.get(enrollmentFactorId)?.verifiedAt === null,
      foreignEnrollment.result
    )

    const bobEnroll = await enrollMfaAction(mfaDeps, bobToken)
    check(
      "enrolling always binds the factor to the session user",
      bobEnroll.ok &&
        mfaStore.factors.get(bobEnroll.data.factorId)?.userId === bobUser.id &&
        mfaUser !== undefined
    )

    const enrolledForAlice = await verifyEnrollmentAction(
      mfaDeps,
      mfaFullToken,
      { factorId: enrollmentFactorId, code: enrollmentCode }
    )
    check(
      "verifyEnrollment enables the factor and rotates the session",
      enrolledForAlice.result.ok &&
        typeof enrolledForAlice.token === "string" &&
        enrolledForAlice.token !== mfaFullToken &&
        mfaStore.factors.get(enrollmentFactorId)?.verifiedAt !== null,
      enrolledForAlice
    )

    const aliceAfterEnroll = enrolledForAlice.token!
    const staleSession = await validateFullSession(mfaStore, mfaFullToken, {
      now: mfaClock.current,
    })
    check(
      "the pre-enrolment session token is revoked after verification",
      !staleSession.ok,
      staleSession
    )

    const bobRemoval = await removeMfaFactorAction(mfaDeps, bobToken, {
      factorId: enrollmentFactorId,
    })
    check(
      "another user cannot remove someone else's factor",
      !bobRemoval.ok &&
        mfaStore.factors.get(enrollmentFactorId) !== undefined,
      bobRemoval
    )

    // A pre-factor session (created before the factor was verified) must not
    // count as aal2 even though pending_totp is false.
    const oldSession = {
      pendingTotp: false,
      createdAt: new Date("2026-04-06T09:00:00.000Z"),
    }
    const laterFactor: MfaFactorRow[] = [
      {
        id: "factor-x",
        userId: "user-x",
        verifiedAt: new Date("2026-04-06T10:00:00.000Z"),
        createdAt: new Date("2026-04-06T09:59:00.000Z"),
      },
    ]
    check(
      "a session older than the verified factor is treated as aal1",
      sessionHasFullAssurance(oldSession, laterFactor) === false &&
        evaluateMfaStepUp({
          hasSession: true,
          hasVerifiedFactor: true,
          fullAssurance: sessionHasFullAssurance(oldSession, laterFactor),
        })
    )

    // Partial session (password only) for an account with a verified factor.
    const partialLogin = await signInAction(mfaDeps, {
      email: mfaEmail,
      password: PASSWORD,
      rememberMe: false,
    })
    const partialToken = partialLogin.token!
    const partialResolution = await resolveSessionState(
      mfaStore,
      partialToken,
      mfaClock.current
    )
    const partialApiDecision = evaluateApiUser({
      resolution: partialResolution,
      suspended: false,
      mfaStepUpRequired:
        partialResolution.status === "pending_mfa"
          ? true
          : partialResolution.status === "authenticated"
            ? evaluateMfaStepUp({
                hasSession: true,
                hasVerifiedFactor: true,
                fullAssurance: partialResolution.status === "authenticated",
              })
            : false,
    })

    check(
      "a partial session is rejected by resolveSessionUser and requireApiUser logic",
      partialLogin.result.ok &&
        partialLogin.result.requiresMfa &&
        partialResolution.status === "pending_mfa" &&
        (await resolveSessionUser(
          mfaStore,
          partialToken,
          mfaClock.current
        )) === null &&
        partialApiDecision.ok === false &&
        partialApiDecision.reason === "mfa_required",
      { partialResolution, partialApiDecision }
    )

    const partialEnroll = await enrollMfaAction(mfaDeps, partialToken)
    const partialVerifyEnrollment = await verifyEnrollmentAction(
      mfaDeps,
      partialToken,
      { factorId: enrollmentFactorId, code: enrollmentCode }
    )
    check(
      "a partial session cannot manage authenticators (skip-challenge attempt)",
      !partialEnroll.ok &&
        !partialVerifyEnrollment.result.ok &&
        partialVerifyEnrollment.result.error.includes("two-factor"),
      { partialEnroll, partialVerifyEnrollment }
    )

    const wrongCode =
      enrollmentCode === "000000" ? "111111" : "000000"
    const wrongMfa = await verifyMfaAction(mfaDeps, partialToken, {
      code: wrongCode,
    })

    mfaClock.current = new Date(mfaClock.current.getTime() + 30_000)
    const challengeCode = generateTotp(enrollmentSecret, {
      at: mfaClock.current,
    })
    const completedMfa = await verifyMfaAction(mfaDeps, partialToken, {
      code: challengeCode,
    })
    const partialAfterComplete = await validateFullSession(
      mfaStore,
      partialToken,
      { now: mfaClock.current }
    )
    check(
      "2FA completion rotates the partial session into a full session",
      !wrongMfa.result.ok &&
        completedMfa.result.ok &&
        typeof completedMfa.token === "string" &&
        completedMfa.token !== partialToken &&
        !partialAfterComplete.ok &&
        partialAfterComplete.reason === "revoked" &&
        (await resolveSessionUser(
          mfaStore,
          completedMfa.token!,
          mfaClock.current
        )) !== null,
      { wrongMfa, completedMfa, partialAfterComplete }
    )

    // Replaying the accepted TOTP on a fresh challenge must fail.
    const replayLogin = await signInAction(mfaDeps, {
      email: mfaEmail,
      password: PASSWORD,
      rememberMe: false,
    })
    const replayAttempt = await verifyMfaAction(
      mfaDeps,
      replayLogin.token!,
      { code: challengeCode }
    )
    check(
      "replaying an accepted TOTP code is rejected",
      !replayAttempt.result.ok,
      replayAttempt.result
    )

    mfaClock.current = new Date(mfaClock.current.getTime() + 30_000)
    const newerCode = generateTotp(enrollmentSecret, {
      at: mfaClock.current,
    })
    const newerChallenge = await verifyMfaAction(
      mfaDeps,
      replayLogin.token!,
      { code: newerCode }
    )
    check(
      "a newer TOTP step completes the fresh challenge",
      newerChallenge.result.ok && typeof newerChallenge.token === "string",
      newerChallenge
    )

    // Recovery code reuse (pure TOTP module; the UI does not yet expose codes,
    // but the single-use claim must hold for when it does).
    const recoveryCodes = generateRecoveryCodes(2)
    const storedCodes: StoredRecoveryCode[] = recoveryCodes.map(
      (code, index) => ({
        id: `rc-${index}`,
        codeHash: hashRecoveryCode(code),
        usedAt: null,
      })
    )
    const recoveryStore = {
      listRecoveryCodes: () =>
        storedCodes.map((row) => ({ ...row })),
      markRecoveryCodeUsed: (id: string, usedAt: Date) => {
        const row = storedCodes.find((candidate) => candidate.id === id)
        if (!row || row.usedAt !== null) return false
        row.usedAt = usedAt
        return true
      },
    }
    const recoveryFirst = await consumeRecoveryCode(
      recoveryCodes[0],
      "user-recovery",
      recoveryStore,
      mfaClock.current
    )
    const recoveryReuse = await consumeRecoveryCode(
      recoveryCodes[0],
      "user-recovery",
      recoveryStore,
      mfaClock.current
    )
    check(
      "a recovery code is single-use (reuse rejected)",
      recoveryFirst && !recoveryReuse,
      { recoveryFirst, recoveryReuse }
    )

    // Removing the last factor works for the owner and drops assurance back.
    const removed = await removeMfaFactorAction(mfaDeps, aliceAfterEnroll, {
      factorId: enrollmentFactorId,
    })
    const stateAfterRemove = buildMfaState({
      session: await mfaStore.findSessionByTokenHash(hashToken(aliceAfterEnroll)),
      factors: await mfaStore.listTotpFactors(mfaUser!.id),
    })
    check(
      "the owner can remove their factor and the state drops back to aal1",
      removed.ok &&
        stateAfterRemove.hasVerifiedFactor === false &&
        stateAfterRemove.currentLevel === "aal1",
      { removed, stateAfterRemove }
    )

    // ---------------------------------------------------------------------
    // Incomplete MFA / QR / suspension decisions
    // ---------------------------------------------------------------------

    check(
      "an account with no verified factor has no step-up to perform",
      evaluateMfaStepUp({
        hasSession: true,
        hasVerifiedFactor: false,
        fullAssurance: false,
      }) === false
    )
    check(
      "an unreadable factor list with a session fails closed",
      evaluateMfaStepUp({
        hasSession: true,
        hasVerifiedFactor: false,
        fullAssurance: false,
        factorsReadFailed: true,
      }) === true
    )
    check(
      "QR data URI is a self-contained SVG",
      encodeQrDataUri("otpauth://totp/Bikry:user@example.com?secret=ABC").startsWith(
        "data:image/svg+xml;charset=utf-8,"
      ) && encodeQrDataUri("hello").includes("svg")
    )
    check(
      "suspension read fails open on a transient failure and detects SUSPENDED",
      evaluateSuspendedRead({ readFailed: true, status: null }) === false &&
        evaluateSuspendedRead({ readFailed: false, status: "SUSPENDED" }) ===
          true &&
        evaluateSuspendedRead({ readFailed: false, status: "ACTIVE" }) === false
    )

    // ---------------------------------------------------------------------
    // Invitations: email mismatch privilege checks + role preservation
    // ---------------------------------------------------------------------

    const invitation: InvitationRecord = {
      id: "inv-1",
      workspaceId: "ws-1",
      workspaceName: "Acme",
      workspaceSlug: "acme",
      role: "ADMIN",
      email: "owner@example.com",
      inviterName: "Inviter",
      expiresAt: new Date("2026-04-10T00:00:00.000Z"),
      acceptedAt: null,
      revokedAt: null,
    }
    let acceptCalls = 0
    let declineCalls = 0
    const gateway: InvitationGateway = {
      findInvitationByTokenHash: async () => ({ ...invitation }),
      acceptInvitation: async (input) => {
        acceptCalls += 1
        return { ok: true, workspaceId: input.workspaceId }
      },
      declineInvitation: async () => {
        declineCalls += 1
        return { ok: true }
      },
    }

    const mismatchAccept = await acceptInvitationForUser({
      gateway,
      user: { id: "user-other", email: "other@example.com" },
      token: "invite-token",
      now: new Date("2026-04-06T00:00:00.000Z"),
    })
    const mismatchDecline = await declineInvitationForUser({
      gateway,
      user: { id: "user-other", email: "other@example.com" },
      token: "invite-token",
      now: new Date("2026-04-06T00:00:00.000Z"),
    })
    check(
      "an invitation cannot be accepted or declined by another email",
      !mismatchAccept.ok &&
        !mismatchDecline.ok &&
        mismatchAccept.error.includes("email address") &&
        acceptCalls === 0 &&
        declineCalls === 0,
      { mismatchAccept, mismatchDecline }
    )

    const matchingAccept = await acceptInvitationForUser({
      gateway,
      user: { id: "user-owner", email: "OWNER@example.com" },
      token: "invite-token",
      now: new Date("2026-04-06T00:00:00.000Z"),
    })
    const matchingDecline = await declineInvitationForUser({
      gateway,
      user: { id: "user-owner", email: "owner@example.com" },
      token: "invite-token",
      now: new Date("2026-04-06T00:00:00.000Z"),
    })
    const expiredInvitationGateway: InvitationGateway = {
      ...gateway,
      findInvitationByTokenHash: async () => ({
        ...invitation,
        expiresAt: new Date("2026-04-01T00:00:00.000Z"),
      }),
    }
    const expiredAccept = await acceptInvitationForUser({
      gateway: expiredInvitationGateway,
      user: { id: "user-owner", email: "owner@example.com" },
      token: "invite-token",
      now: new Date("2026-04-06T00:00:00.000Z"),
    })
    check(
      "the matching email can accept/decline and expired invites are refused",
      matchingAccept.ok &&
        matchingAccept.data.workspaceId === "ws-1" &&
        matchingDecline.ok &&
        !expiredAccept.ok &&
        acceptCalls === 1 &&
        declineCalls === 1,
      { matchingAccept, matchingDecline, expiredAccept }
    )
    check(
      "accepting an invitation never lowers an existing role",
      highestInvitationRole("OWNER", "STAFF") === "OWNER" &&
        highestInvitationRole("STAFF", "ADMIN") === "ADMIN" &&
        highestInvitationRole(null, "STAFF") === "STAFF"
    )
  } finally {
    setEnv("AUTH_TOTP_ENCRYPTION_KEY", originalKey)
    setEnv("AUTH_SESSION_TTL_DAYS", originalTtl)
  }

  finish("auth-wiring")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
