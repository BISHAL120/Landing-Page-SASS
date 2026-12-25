/**
 * Application-owned auth core.
 *
 * Mocked/fake database - no Postgres, no network. These checks cover the
 * boundaries that fail silently or dangerously if they regress: Argon2id
 * hashing, opaque token storage, session expiry/revocation/rotation, single-use
 * reset tokens, enumeration-safe login errors and dummy verification, rate
 * limit lockouts, RFC 6238 TOTP vectors with replay rejection, single-use
 * recovery codes, RBAC/platform-admin separation and cookie flags.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import { classifySessionCookie } from "../../lib/auth/cookies.ts"
import {
  buildMfaState,
  evaluateMfaStepUp,
  sessionHasFullAssurance,
} from "../../lib/auth/session-core.ts"
import {
  generateToken,
  hashToken,
  constantTimeEqual,
} from "../../lib/auth/tokens.ts"
import { query, type QueryClient } from "../../lib/db/query.ts"
import {
  DUMMY_PASSWORD_HASH,
  PASSWORD_HASH_OPTIONS,
  hashPassword,
  passwordNeedsRehash,
  validatePassword,
  verifyDummyPassword,
  verifyPassword,
} from "../../lib/auth/passwords.ts"
import { hash as argon2Hash } from "@node-rs/argon2"
import {
  decryptTotpSecret,
  encryptTotpSecret,
} from "../../lib/auth/secret-box.ts"
import {
  base32Decode,
  base32Encode,
  buildTotpUri,
  consumeRecoveryCode,
  generateRecoveryCodes,
  generateTotp,
  generateTotpSecret,
  hashRecoveryCode,
  hotp,
  normalizeRecoveryCode,
  verifyTotp,
  type StoredRecoveryCode,
} from "../../lib/auth/totp.ts"
import {
  clearSessionCookie,
  createSession,
  revokeAllSessions,
  revokeSession,
  rotateSession,
  sessionCookieForSession,
  sessionCookieOptions,
  sessionMaxAgeSeconds,
  serializeSessionCookie,
  sessionTtlDays,
  validateFullSession,
  validateSession,
  SESSION_COOKIE_NAME,
  type SessionRecord,
} from "../../lib/auth/sessions.ts"
import {
  DEFAULT_LOGIN_RATE_LIMIT,
  enforceLoginRateLimit,
  evaluateLoginRateLimit,
  type LoginAttemptRecord,
  type RateLimitPolicy,
} from "../../lib/auth/rate-limit.ts"
import {
  PermissionDeniedError,
  PlatformAdminRequiredError,
  can,
  canTenant,
  isPlatformAdmin,
  requirePermission,
  requirePlatformAdmin,
  requireTenantPermission,
} from "../../lib/auth/rbac.ts"
import {
  INVALID_CREDENTIALS_MESSAGE,
  createAuthService,
  normalizeEmail,
  type AuthServiceDependencies,
  type AuthStore,
  type AuthTokenRecord,
  type AuthUser,
  type TotpFactorRecord,
} from "../../lib/auth/service.ts"
import type { ListLoginAttemptsQuery } from "../../lib/auth/rate-limit.ts"

const { check, finish } = createChecker()

// ---------------------------------------------------------------------------
// In-memory AuthStore fake
// ---------------------------------------------------------------------------

class FakeAuthStore implements AuthStore {
  users = new Map<string, AuthUser>()
  profiles = new Map<
    string,
    { id: string; email: string; fullName: string | null }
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

  addTotpFactor(input: {
    userId: string
    secretEncrypted: string
    verifiedAt: Date | null
    createdAt: Date
  }): TotpFactorRecord {
    const factor: TotpFactorRecord = {
      id: this.nextId("factor"),
      userId: input.userId,
      secretEncrypted: input.secretEncrypted,
      verifiedAt: input.verifiedAt,
      lastUsedStep: null,
      createdAt: input.createdAt,
    }
    this.factors.set(factor.id, factor)
    return { ...factor }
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
}

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

function withEnv<T>(name: string, value: string | undefined, run: () => T): T {
  const previous = process.env[name]
  setEnv(name, value)
  try {
    return run()
  } finally {
    setEnv(name, previous)
  }
}

async function main() {
  const originalTotpKey = process.env.AUTH_TOTP_ENCRYPTION_KEY
  const originalSessionTtl = process.env.AUTH_SESSION_TTL_DAYS
  const originalNodeEnv = process.env.NODE_ENV

  try {
    // -----------------------------------------------------------------------
    // Tokens
    // -----------------------------------------------------------------------

    const tokenA = generateToken()
    const tokenB = generateToken()

    check(
      "tokens are 32+ random bytes encoded as base64url",
      tokenA.length >= 43 && /^[A-Za-z0-9_-]+$/.test(tokenA),
      { length: tokenA.length }
    )
    check("two generated tokens are unique", tokenA !== tokenB)
    check(
      "token hashes are deterministic sha256 hex",
      hashToken(tokenA) === hashToken(tokenA) &&
        /^[0-9a-f]{64}$/.test(hashToken(tokenA))
    )
    check(
      "hashed tokens do not reveal the token",
      hashToken(tokenA) !== tokenA && !hashToken(tokenA).includes(tokenA)
    )
    check(
      "token hashes differ for different tokens",
      hashToken(tokenA) !== hashToken(tokenB)
    )
    check(
      "constant-time compare matches equal values and rejects unequal lengths",
      constantTimeEqual("abc", "abc") &&
        !constantTimeEqual("abc", "abd") &&
        !constantTimeEqual("abc", "abcd")
    )

    let shortTokenRejected = false
    try {
      generateToken(8)
    } catch {
      shortTokenRejected = true
    }
    check("tokens shorter than 32 bytes are refused", shortTokenRejected)

    // -----------------------------------------------------------------------
    // Passwords
    // -----------------------------------------------------------------------

    const password = "a sufficiently long passphrase"
    const passwordHash = await hashPassword(password)

    check(
      "Argon2id hash uses the OWASP parameters",
      passwordHash.startsWith("$argon2id$v=19$m=19456,t=2,p=1$") &&
        PASSWORD_HASH_OPTIONS.memoryCost === 19456 &&
        PASSWORD_HASH_OPTIONS.timeCost === 2 &&
        PASSWORD_HASH_OPTIONS.parallelism === 1,
      passwordHash
    )
    check(
      "the correct password verifies",
      await verifyPassword(password, passwordHash)
    )
    check(
      "a wrong password is rejected",
      !(await verifyPassword("a different long passphrase", passwordHash))
    )
    check(
      "salting makes two hashes of the same password differ",
      (await hashPassword(password)) !== passwordHash
    )
    check(
      "a malformed hash fails closed",
      !(await verifyPassword(password, "not-a-phc-hash"))
    )
    check(
      "the dummy hash verifies and dummy verification runs without throwing",
      (await verifyPassword("anything", DUMMY_PASSWORD_HASH)) === false
    )

    let dummyThrew = false
    try {
      await verifyDummyPassword("unknown-account-password")
    } catch {
      dummyThrew = true
    }
    check("dummy verification does not throw", !dummyThrew)

    check(
      "a current hash does not need rehashing",
      !passwordNeedsRehash(passwordHash)
    )

    const legacyHash = await argon2Hash(password, {
      algorithm: PASSWORD_HASH_OPTIONS.algorithm,
      version: PASSWORD_HASH_OPTIONS.version,
      memoryCost: 4096,
      timeCost: 1,
      parallelism: 1,
      outputLen: 32,
    })

    check(
      "a hash with weaker parameters is flagged for rehash",
      passwordNeedsRehash(legacyHash)
    )
    check(
      "a malformed hash is flagged for rehash",
      passwordNeedsRehash("garbage")
    )

    const passPolicy = validatePassword(password, "someone@example.com")
    check("a long plain-language password is accepted", passPolicy.ok)
    check(
      "a password shorter than 10 characters is rejected",
      !validatePassword("ninechars", "someone@example.com").ok
    )
    check(
      "a password equal to the email local part is rejected",
      !validatePassword("longlocalname", "longlocalname@example.com").ok
    )
    check(
      "no composition categories are required",
      validatePassword("alllowercasewords", "x@example.com").ok
    )

    // -----------------------------------------------------------------------
    // Secret box (AES-256-GCM, versioned)
    // -----------------------------------------------------------------------

    const encryptionKey = Buffer.alloc(32, 7).toString("base64")
    process.env.AUTH_TOTP_ENCRYPTION_KEY = encryptionKey

    const totpSecretSample = "JBSWY3DPEHPK3PXP"
    const sealed = encryptTotpSecret(totpSecretSample)
    const sealedAgain = encryptTotpSecret(totpSecretSample)

    check(
      "TOTP secrets encrypt in a versioned four-part format",
      sealed.startsWith("v1:") && sealed.split(":").length === 4,
      sealed
    )
    check(
      "TOTP secrets round-trip through AES-256-GCM",
      decryptTotpSecret(sealed) === totpSecretSample
    )
    check(
      "encrypting the same secret twice uses a fresh IV",
      sealed !== sealedAgain
    )

    const sealedParts = sealed.split(":")
    const tamperedTag = `${sealedParts[2].startsWith("A") ? "B" : "A"}${sealedParts[2].slice(1)}`
    const tamperedSealed = [
      sealedParts[0],
      sealedParts[1],
      tamperedTag,
      sealedParts[3],
    ].join(":")

    let tamperRejected = false
    try {
      decryptTotpSecret(tamperedSealed)
    } catch {
      tamperRejected = true
    }
    check("a tampered TOTP ciphertext fails to decrypt", tamperRejected)

    let badVersionRejected = false
    try {
      decryptTotpSecret(`v2:${sealed.split(":").slice(1).join(":")}`)
    } catch {
      badVersionRejected = true
    }
    check("an unsupported secret format version is refused", badVersionRejected)

    setEnv("AUTH_TOTP_ENCRYPTION_KEY", undefined)
    let missingKeyRejected = false
    try {
      encryptTotpSecret(totpSecretSample)
    } catch {
      missingKeyRejected = true
    }
    process.env.AUTH_TOTP_ENCRYPTION_KEY = encryptionKey
    check("encryption refuses a missing key", missingKeyRejected)

    // -----------------------------------------------------------------------
    // TOTP (RFC 6238) and recovery codes
    // -----------------------------------------------------------------------

    const rfcSecretAscii = "12345678901234567890"
    const rfcSecretBase32 = base32Encode(Buffer.from(rfcSecretAscii))

    check(
      "base32 encodes the RFC secret",
      rfcSecretBase32 === "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
      rfcSecretBase32
    )
    check(
      "base32 decode reverses encode",
      base32Decode(rfcSecretBase32).toString("utf8") === rfcSecretAscii
    )

    const rfcVectors: Array<[number, string]> = [
      [59, "94287082"],
      [1111111109, "07081804"],
      [1111111111, "14050471"],
      [1234567890, "89005924"],
      [2000000000, "69279037"],
      [20000000000, "65353130"],
    ]

    for (const [seconds, expected] of rfcVectors) {
      const generated = generateTotp(rfcSecretBase32, {
        at: seconds * 1000,
        digits: 8,
      })
      check(
        `RFC 6238 vector at T=${seconds} yields ${expected}`,
        generated === expected,
        generated
      )
    }

    check(
      "HOTP counter 1 matches the RFC 4226 value",
      hotp(rfcSecretBase32, 1) === "287082",
      hotp(rfcSecretBase32, 1)
    )

    const generatedSecret = generateTotpSecret()
    check(
      "generated TOTP secrets are 160-bit base32",
      generatedSecret.length === 32 && /^[A-Z2-7]+$/.test(generatedSecret),
      generatedSecret
    )

    const totpTestTime = 1_700_000_000_000
    const stepCode = generateTotp(generatedSecret, { at: totpTestTime })

    const valid = await verifyTotp(generatedSecret, stepCode, {
      at: totpTestTime,
    })
    check("a current TOTP code verifies", valid.ok)

    const previousCode = generateTotp(generatedSecret, {
      at: totpTestTime - 30_000,
    })
    const nextCode = generateTotp(generatedSecret, {
      at: totpTestTime + 30_000,
    })
    const farCode = generateTotp(generatedSecret, {
      at: totpTestTime + 60_000,
    })

    check(
      "a code from one step behind is accepted inside the ±1 window",
      (await verifyTotp(generatedSecret, previousCode, { at: totpTestTime })).ok
    )
    check(
      "a code from one step ahead is accepted inside the ±1 window",
      (await verifyTotp(generatedSecret, nextCode, { at: totpTestTime })).ok
    )
    check(
      "a code two steps away is rejected",
      !(await verifyTotp(generatedSecret, farCode, { at: totpTestTime })).ok
    )
    check(
      "a malformed TOTP code is rejected",
      !(await verifyTotp(generatedSecret, "12ab56", { at: totpTestTime })).ok
    )

    let lastUsedStep: number | null = null
    const guard = {
      getLastUsedStep: () => lastUsedStep,
      setLastUsedStep: (step: number) => {
        lastUsedStep = step
      },
    }

    const firstUse = await verifyTotp(generatedSecret, stepCode, {
      at: totpTestTime,
      replayGuard: guard,
    })
    const replayUse = await verifyTotp(generatedSecret, stepCode, {
      at: totpTestTime,
      replayGuard: guard,
    })

    check(
      "the first TOTP use records its step",
      firstUse.ok && lastUsedStep === firstUse.step,
      { firstUse, lastUsedStep }
    )
    check(
      "reusing the same TOTP code is rejected as a replay",
      !replayUse.ok && replayUse.reason === "replayed",
      replayUse
    )

    const nextTimeCode = generateTotp(generatedSecret, {
      at: totpTestTime + 30_000,
    })
    const nextUse = await verifyTotp(generatedSecret, nextTimeCode, {
      at: totpTestTime + 30_000,
      replayGuard: guard,
    })
    check(
      "a newer TOTP step is accepted after a replay",
      nextUse.ok &&
        firstUse.ok &&
        nextUse.step === firstUse.step + 1,
      nextUse
    )

    const staleAfterNext = await verifyTotp(generatedSecret, stepCode, {
      at: totpTestTime + 30_000,
      replayGuard: guard,
    })
    check(
      "an older step is replay-rejected once a newer step was used",
      !staleAfterNext.ok && staleAfterNext.reason === "replayed",
      staleAfterNext
    )

    const otpauthUri = buildTotpUri({
      secret: generatedSecret,
      accountName: "alice@example.com",
      issuer: "Bikry",
    })
    const parsedUri = new URL(otpauthUri)

    check(
      "otpauth URI carries the issuer, account and TOTP parameters",
      parsedUri.protocol === "otpauth:" &&
        parsedUri.host === "totp" &&
        otpauthUri.includes("Bikry:alice%40example.com") &&
        parsedUri.searchParams.get("secret") === generatedSecret &&
        parsedUri.searchParams.get("issuer") === "Bikry" &&
        parsedUri.searchParams.get("digits") === "6" &&
        parsedUri.searchParams.get("period") === "30" &&
        parsedUri.searchParams.get("algorithm") === "SHA1",
      otpauthUri
    )

    const recoveryCodes = generateRecoveryCodes(10)
    check(
      "ten grouped recovery codes are generated and unique",
      recoveryCodes.length === 10 &&
        new Set(recoveryCodes).size === 10 &&
        recoveryCodes.every((code) => /^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/.test(code)),
      recoveryCodes
    )
    check(
      "recovery code hashing is normalised and not reversible",
      hashRecoveryCode(recoveryCodes[0]) ===
        hashRecoveryCode(
          ` ${recoveryCodes[0].toLowerCase().replace(/-/g, " ")} `
        ) &&
        hashRecoveryCode(recoveryCodes[0]) !== recoveryCodes[0] &&
        normalizeRecoveryCode(recoveryCodes[0]).length === 16
    )

    const storedRecoveryCodes: StoredRecoveryCode[] = recoveryCodes
      .slice(0, 3)
      .map((code, index) => ({
        id: `rc-${index}`,
        codeHash: hashRecoveryCode(code),
        usedAt: null,
      }))

    const recoveryStore = {
      listRecoveryCodes: () => storedRecoveryCodes.map((row) => ({ ...row })),
      markRecoveryCodeUsed: (id: string, usedAt: Date) => {
        const row = storedRecoveryCodes.find((candidate) => candidate.id === id)
        if (!row || row.usedAt !== null) {
          return false
        }
        row.usedAt = usedAt
        return true
      },
    }

    const recoveryNow = new Date("2026-01-01T00:00:00Z")
    const firstRecovery = await consumeRecoveryCode(
      recoveryCodes[0],
      "user-1",
      recoveryStore,
      recoveryNow
    )
    const secondRecovery = await consumeRecoveryCode(
      recoveryCodes[0],
      "user-1",
      recoveryStore,
      recoveryNow
    )
    const otherRecovery = await consumeRecoveryCode(
      recoveryCodes[1].toLowerCase(),
      "user-1",
      recoveryStore,
      recoveryNow
    )
    const unknownRecovery = await consumeRecoveryCode(
      generateRecoveryCodes(1)[0],
      "user-1",
      recoveryStore,
      recoveryNow
    )

    check(
      "a recovery code can be consumed once",
      firstRecovery && storedRecoveryCodes[0].usedAt !== null
    )
    check("a used recovery code is refused on reuse", !secondRecovery)
    check(
      "a different recovery code still works after normalisation",
      otherRecovery
    )
    check("an unknown recovery code is refused", !unknownRecovery)

    // -----------------------------------------------------------------------
    // Rate limit (pure and injected query)
    // -----------------------------------------------------------------------

    const rateNow = new Date("2026-01-01T12:00:00.000Z")
    const ratePolicy: RateLimitPolicy = {
      windowMs: 60_000,
      emailFailureLimit: 3,
      ipFailureLimit: 5,
      baseLockoutMs: 10_000,
      maxLockoutMs: 40_000,
    }

    const failuresFor = (
      count: number,
      options: {
        email?: string
        ip?: string | null
        base?: Date
        success?: boolean
      } = {}
    ): LoginAttemptRecord[] =>
      Array.from({ length: count }, (_, index) => ({
        emailLower: options.email ?? "alice@example.com",
        ip: options.ip === undefined ? "203.0.113.5" : options.ip,
        success: options.success ?? false,
        createdAt: new Date(
          (options.base ?? rateNow).getTime() - index * 1000
        ),
      }))

    const underLimit = evaluateLoginRateLimit(failuresFor(2), {
      emailLower: "alice@example.com",
      ip: "203.0.113.5",
      now: rateNow,
      policy: ratePolicy,
    })
    check("attempts below the email limit are allowed", underLimit.allowed)

    const atLimit = evaluateLoginRateLimit(failuresFor(3), {
      emailLower: "alice@example.com",
      ip: "203.0.113.5",
      now: rateNow,
      policy: ratePolicy,
    })
    check(
      "reaching the email failure limit locks the account",
      !atLimit.allowed &&
        atLimit.scope === "email" &&
        atLimit.retryAfterMs === ratePolicy.baseLockoutMs,
      atLimit
    )

    const afterBase = new Date(rateNow.getTime() + 10_000)
    const unlocked = evaluateLoginRateLimit(failuresFor(3), {
      emailLower: "alice@example.com",
      ip: "203.0.113.5",
      now: afterBase,
      policy: ratePolicy,
    })
    check("the lockout expires after the base duration", unlocked.allowed)

    const exponential = evaluateLoginRateLimit(failuresFor(4), {
      emailLower: "alice@example.com",
      ip: "203.0.113.5",
      now: rateNow,
      policy: ratePolicy,
    })
    check(
      "each failure past the limit doubles the lockout",
      !exponential.allowed &&
        exponential.retryAfterMs === ratePolicy.baseLockoutMs * 2,
      exponential
    )

    const capped = evaluateLoginRateLimit(failuresFor(10), {
      emailLower: "alice@example.com",
      ip: "203.0.113.5",
      now: rateNow,
      policy: ratePolicy,
    })
    check(
      "the exponential lockout is capped at maxLockoutMs",
      !capped.allowed && capped.retryAfterMs === ratePolicy.maxLockoutMs,
      capped
    )

    const oldFailures = [
      {
        emailLower: "alice@example.com",
        ip: "203.0.113.5",
        success: false,
        createdAt: new Date(rateNow.getTime() - 120_000),
      },
      ...failuresFor(2),
    ]
    const windowed = evaluateLoginRateLimit(oldFailures, {
      emailLower: "alice@example.com",
      ip: "203.0.113.5",
      now: rateNow,
      policy: ratePolicy,
    })
    check(
      "failures outside the window are ignored",
      windowed.allowed && windowed.emailFailures === 2,
      windowed
    )

    const afterSuccess = [
      ...failuresFor(3, { base: new Date(rateNow.getTime() - 30_000) }),
      {
        emailLower: "alice@example.com",
        ip: "203.0.113.5",
        success: true,
        createdAt: new Date(rateNow.getTime() - 10_000),
      },
    ]
    const resetDecision = evaluateLoginRateLimit(afterSuccess, {
      emailLower: "alice@example.com",
      ip: "203.0.113.5",
      now: rateNow,
      policy: ratePolicy,
    })
    check(
      "a successful sign-in clears the email failure streak",
      resetDecision.allowed && resetDecision.emailFailures === 0,
      resetDecision
    )

    const distributedIpFailures: LoginAttemptRecord[] = Array.from(
      { length: 5 },
      (_, index) => ({
        emailLower: `user${index}@example.com`,
        ip: "198.51.100.9",
        success: false,
        createdAt: new Date(rateNow.getTime() - index * 1000),
      })
    )
    const ipLocked = evaluateLoginRateLimit(distributedIpFailures, {
      emailLower: "someone-new@example.com",
      ip: "198.51.100.9",
      now: rateNow,
      policy: ratePolicy,
    })
    check(
      "per-IP failures across different emails lock the IP scope",
      !ipLocked.allowed && ipLocked.scope === "ip",
      ipLocked
    )

    let seenSince: Date | null = null
    const enforced = await enforceLoginRateLimit(
      async (query) => {
        seenSince = query.since
        return failuresFor(3)
      },
      {
        emailLower: "alice@example.com",
        ip: "203.0.113.5",
        now: rateNow,
        policy: ratePolicy,
      }
    )
    check(
      "enforceLoginRateLimit injects the query window and evaluates it",
      !enforced.allowed &&
        seenSince !== null &&
        (seenSince as Date).getTime() === rateNow.getTime() - ratePolicy.windowMs,
      { enforced, seenSince }
    )

    // -----------------------------------------------------------------------
    // RBAC
    // -----------------------------------------------------------------------

    check("OWNER can manage billing", can(["OWNER"], "billing.manage"))
    check("ADMIN cannot manage billing", !can(["ADMIN"], "billing.manage"))
    check("ADMIN can manage stores", can(["ADMIN"], "store.manage"))
    check("STAFF can view orders", can(["STAFF"], "order.view"))
    check("STAFF cannot manage stores", !can(["STAFF"], "store.manage"))
    check("no roles grants nothing", !can([], "order.view"))

    let deniedError: unknown
    try {
      requirePermission(["STAFF"], "billing.manage")
    } catch (error) {
      deniedError = error
    }
    check(
      "requirePermission throws a typed PermissionDeniedError",
      deniedError instanceof PermissionDeniedError &&
        deniedError.permission === "billing.manage" &&
        deniedError.code === "PERMISSION_DENIED",
      deniedError
    )

    let allowedDidNotThrow = true
    try {
      requirePermission(["OWNER"], "billing.manage")
    } catch {
      allowedDidNotThrow = false
    }
    check("requirePermission allows a granted permission", allowedDidNotThrow)

    check(
      "platform admin does not implicitly grant tenant data access",
      !canTenant(
        { roles: [], isPlatformAdmin: true },
        "store.manage"
      ) && !canTenant({ roles: [], isPlatformAdmin: true }, "order.view")
    )
    const tenantOwner = { roles: ["OWNER"] as const, isPlatformAdmin: false }
    check(
      "a tenant role does not make someone a platform admin",
      !isPlatformAdmin(tenantOwner) &&
        canTenant(tenantOwner, "billing.manage")
    )

    let tenantDenied: unknown
    try {
      requireTenantPermission(
        { roles: ["ADMIN"], isPlatformAdmin: true },
        "billing.manage"
      )
    } catch (error) {
      tenantDenied = error
    }
    check(
      "requireTenantPermission refuses a platform admin without the role",
      tenantDenied instanceof PermissionDeniedError,
      tenantDenied
    )

    let platformDenied: unknown
    try {
      requirePlatformAdmin({ isPlatformAdmin: false })
    } catch (error) {
      platformDenied = error
    }
    check(
      "requirePlatformAdmin throws when the flag is absent",
      platformDenied instanceof PlatformAdminRequiredError,
      platformDenied
    )

    let platformAllowed = true
    try {
      requirePlatformAdmin({ isPlatformAdmin: true })
    } catch {
      platformAllowed = false
    }
    check("requirePlatformAdmin passes a platform admin", platformAllowed)

    // -----------------------------------------------------------------------
    // Sessions (fake store)
    // -----------------------------------------------------------------------

    const sessionStore = new FakeAuthStore()
    const sessionNow = new Date("2026-02-01T00:00:00.000Z")
    const created = await createSession(sessionStore, {
      userId: "user-session",
      now: sessionNow,
      ttlDays: 1,
    })

    check(
      "createSession returns a token but stores only its hash",
      created.session.tokenHash === hashToken(created.token) &&
        created.session.tokenHash !== created.token &&
        created.session.expiresAt.getTime() ===
          sessionNow.getTime() + 24 * 60 * 60 * 1000
    )

    const validSession = await validateSession(sessionStore, created.token, {
      now: new Date(sessionNow.getTime() + 60_000),
    })
    check("a live session validates", validSession.ok)

    const throttled = await validateSession(sessionStore, created.token, {
      now: new Date(sessionNow.getTime() + 60_000),
    })
    const storedBeforeTouch = await sessionStore.findSessionById(created.session.id)
    check(
      "last_seen is throttled inside the touch interval",
      throttled.ok &&
        storedBeforeTouch?.lastSeenAt.getTime() === sessionNow.getTime()
    )

    const touched = await validateSession(sessionStore, created.token, {
      now: new Date(sessionNow.getTime() + 6 * 60_000),
    })
    const storedAfterTouch = await sessionStore.findSessionById(created.session.id)
    check(
      "last_seen slides after the throttle interval",
      touched.ok &&
        storedAfterTouch?.lastSeenAt.getTime() ===
          sessionNow.getTime() + 6 * 60_000
    )

    const expired = await validateSession(sessionStore, created.token, {
      now: new Date(sessionNow.getTime() + 2 * 24 * 60 * 60 * 1000),
    })
    check("an expired session is refused", !expired.ok && expired.reason === "expired")

    const rotated = await rotateSession(sessionStore, created.token, {
      now: new Date(sessionNow.getTime() + 2 * 60_000),
      ttlDays: 2,
    })
    check(
      "rotateSession issues a new token and revokes the old session",
      rotated.ok &&
        rotated.token !== created.token &&
        rotated.session.id !== created.session.id &&
        rotated.session.tokenHash === hashToken(rotated.token),
      rotated
    )

    const oldAfterRotate = await validateSession(sessionStore, created.token, {
      now: new Date(sessionNow.getTime() + 3 * 60_000),
    })
    check(
      "the old token is refused after rotation",
      !oldAfterRotate.ok && oldAfterRotate.reason === "revoked"
    )

    const newAfterRotate = await validateSession(sessionStore, rotated.ok ? rotated.token : "", {
      now: new Date(sessionNow.getTime() + 3 * 60_000),
    })
    check("the rotated token validates", newAfterRotate.ok)

    const revoked = await revokeSession(
      sessionStore,
      rotated.ok ? rotated.token : "",
      new Date(sessionNow.getTime() + 4 * 60_000)
    )
    const afterRevoke = await validateSession(
      sessionStore,
      rotated.ok ? rotated.token : "",
      { now: new Date(sessionNow.getTime() + 5 * 60_000) }
    )
    check(
      "revokeSession stops the token from validating",
      revoked && !afterRevoke.ok && afterRevoke.reason === "revoked"
    )

    const siblingA = await createSession(sessionStore, {
      userId: "user-session",
      now: sessionNow,
      ttlDays: 1,
    })
    const siblingB = await createSession(sessionStore, {
      userId: "user-session",
      now: sessionNow,
      ttlDays: 1,
    })
    const otherUser = await createSession(sessionStore, {
      userId: "user-other",
      now: sessionNow,
      ttlDays: 1,
    })
    const revokedCount = await revokeAllSessions(sessionStore, "user-session", {
      now: new Date(sessionNow.getTime() + 6 * 60_000),
    })
    const siblingAfter = await validateSession(sessionStore, siblingA.token, {
      now: new Date(sessionNow.getTime() + 7 * 60_000),
    })
    const otherAfter = await validateSession(sessionStore, otherUser.token, {
      now: new Date(sessionNow.getTime() + 7 * 60_000),
    })
    check(
      "revokeAllSessions revokes every session for that user only",
      revokedCount >= 2 &&
        !siblingAfter.ok &&
        siblingB.token !== "" &&
        otherAfter.ok,
      { revokedCount, siblingAfter, otherAfter }
    )

    // Cookie helpers
    const devOptions = sessionCookieOptions({ maxAgeSeconds: 3600 })
    check(
      "session cookie options carry httpOnly, SameSite=Lax and Path=/",
      devOptions.name === SESSION_COOKIE_NAME &&
        devOptions.httpOnly === true &&
        devOptions.sameSite === "lax" &&
        devOptions.path === "/" &&
        devOptions.maxAge === 3600
    )
    check(
      "Secure is off outside production when defaulted",
      withEnv("NODE_ENV", "development", () =>
        sessionCookieOptions({ maxAgeSeconds: 60 }).secure === false
      )
    )
    check(
      "Secure is on in production when defaulted",
      withEnv("NODE_ENV", "production", () =>
        sessionCookieOptions({ maxAgeSeconds: 60 }).secure === true
      )
    )

    const cookieHeader = serializeSessionCookie("token-value", {
      maxAgeSeconds: 7200,
      secure: true,
    })
    check(
      "serialised cookie includes flags and Max-Age",
      cookieHeader.startsWith(`${SESSION_COOKIE_NAME}=token-value;`) &&
        cookieHeader.includes("Path=/") &&
        cookieHeader.includes("Max-Age=7200") &&
        cookieHeader.includes("HttpOnly") &&
        cookieHeader.includes("SameSite=Lax") &&
        cookieHeader.includes("Secure"),
      cookieHeader
    )
    check(
      "serialised cookie omits Secure when not secure",
      !serializeSessionCookie("token-value", {
        maxAgeSeconds: 60,
        secure: false,
      }).includes("Secure")
    )
    check(
      "clearing the cookie uses Max-Age=0",
      clearSessionCookie(false).includes("Max-Age=0")
    )
    check(
      "session max-age is aligned to the session expiry",
      sessionMaxAgeSeconds(
        new Date("2026-01-01T01:00:00.000Z"),
        new Date("2026-01-01T00:00:00.000Z")
      ) === 3600 &&
        sessionCookieForSession(
          "token",
          { expiresAt: new Date("2026-01-01T00:01:30.000Z") },
          { now: new Date("2026-01-01T00:00:00.000Z"), secure: false }
        ).includes("Max-Age=90")
    )

    check(
      "session cookie classifier distinguishes absent, malformed and present",
      classifySessionCookie(null) === "absent" &&
        classifySessionCookie("short") === "malformed" &&
        classifySessionCookie(generateToken()) === "present"
    )

    const mfaSessionBase: SessionRecord = {
      id: "session-mfa",
      userId: "user-mfa",
      tokenHash: hashToken("token-mfa"),
      createdAt: sessionNow,
      expiresAt: new Date(sessionNow.getTime() + 60_000),
      lastSeenAt: sessionNow,
      revokedAt: null,
      pendingTotp: true,
      userAgent: null,
      ip: null,
    }
    const factorRows = [
      {
        id: "factor-mfa",
        userId: "user-mfa",
        verifiedAt: sessionNow,
        createdAt: sessionNow,
      },
    ]
    const partialMfaState = buildMfaState({
      session: mfaSessionBase,
      factors: factorRows,
    })
    check(
      "MFA state reports aal1/aal2 for a pending session with a verified factor",
      partialMfaState.currentLevel === "aal1" &&
        partialMfaState.nextLevel === "aal2" &&
        partialMfaState.hasVerifiedFactor === true &&
        evaluateMfaStepUp({
          hasSession: true,
          hasVerifiedFactor: true,
          fullAssurance: sessionHasFullAssurance(mfaSessionBase, factorRows),
        }) === true &&
        sessionHasFullAssurance(
          { ...mfaSessionBase, pendingTotp: false },
          factorRows
        ) === true
    )
    check(
      "a session older than its verified factor does not count as aal2",
      sessionHasFullAssurance(
        {
          pendingTotp: false,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
        [
          {
            id: "factor-later",
            userId: "user-mfa",
            verifiedAt: new Date("2026-01-02T00:00:00.000Z"),
            createdAt: new Date("2026-01-02T00:00:00.000Z"),
          },
        ]
      ) === false
    )
    check(
      "a pending-TOTP session stays partial even when no verified factor remains",
      sessionHasFullAssurance(
        { pendingTotp: true, createdAt: sessionNow },
        []
      ) === false
    )

    check(
      "AUTH_SESSION_TTL_DAYS drives the session lifetime",
      withEnv("AUTH_SESSION_TTL_DAYS", "14", () => sessionTtlDays() === 14)
    )
    let badTtlRejected = false
    withEnv("AUTH_SESSION_TTL_DAYS", "0", () => {
      try {
        sessionTtlDays()
      } catch {
        badTtlRejected = true
      }
    })
    check("an invalid AUTH_SESSION_TTL_DAYS is refused", badTtlRejected)

    // -----------------------------------------------------------------------
    // Service flows
    // -----------------------------------------------------------------------

    const store = new FakeAuthStore()
    const clock = { current: new Date("2026-03-01T10:00:00.000Z") }
    let dummyVerifyCalls = 0

    const makeService = (
      overrides: Partial<AuthServiceDependencies> = {}
    ) =>
      createAuthService({
        store,
        now: () => clock.current,
        verifyDummyPassword: async (candidate) => {
          dummyVerifyCalls += 1
          await verifyDummyPassword(candidate)
        },
        rateLimitPolicy: {
          emailFailureLimit: 12,
          ipFailureLimit: 100,
        },
        ...overrides,
      })

    const service = makeService()
    const accountEmail = "Alice@Example.com"
    const accountPassword = "correct horse battery staple"

    const registered = await service.register({
      email: accountEmail,
      password: accountPassword,
      fullName: "Alice Example",
    })

    check(
      "register returns a verification token and stores no plaintext password",
      registered.ok &&
        typeof registered.emailVerificationToken === "string" &&
        registered.emailVerificationToken.length >= 43
    )

    const storedUser = await store.findUserByEmail(normalizeEmail(accountEmail))
    const storedVerifyToken =
      registered.ok && registered.emailVerificationToken
        ? [...store.tokens.values()].find(
            (token) =>
              token.tokenHash === hashToken(registered.emailVerificationToken!)
          )
        : undefined

    check(
      "the stored user has an Argon2id hash and lowercased email lookup",
      storedUser !== null &&
        storedUser.email === "alice@example.com" &&
        storedUser.passwordHash !== accountPassword &&
        storedUser.passwordHash.startsWith("$argon2id$"),
      storedUser
    )
    check(
      "register creates a profile row with the supplied full name",
      storedUser !== null &&
        store.profiles.size === 1 &&
        store.profiles.get(storedUser.id)?.email === "alice@example.com" &&
        store.profiles.get(storedUser.id)?.fullName === "Alice Example",
      [...store.profiles.values()]
    )
    check(
      "the email verification token is stored only as a hash",
      storedVerifyToken !== undefined &&
        storedVerifyToken.purpose === "email_verify" &&
        storedVerifyToken.tokenHash ===
          hashToken(registered.ok ? registered.emailVerificationToken! : "") &&
        !storedVerifyToken.tokenHash.includes(
          registered.ok ? registered.emailVerificationToken! : "missing"
        ),
      storedVerifyToken
    )

    const duplicate = await service.register({
      email: "ALICE@example.com",
      password: accountPassword,
      fullName: "Someone Else",
    })
    check(
      "duplicate registration succeeds uniformly without a new token",
      duplicate.ok &&
        duplicate.emailVerificationToken === null &&
        store.users.size === 1
    )
    check(
      "duplicate registration does not error, duplicate or overwrite the profile",
      store.profiles.size === 1 &&
        storedUser !== null &&
        store.profiles.get(storedUser.id)?.fullName === "Alice Example",
      [...store.profiles.values()]
    )

    const weak = await service.register({
      email: "bob@example.com",
      password: "short",
    })
    check(
      "registration enforces the password policy",
      !weak.ok && weak.code === "weak_password",
      weak
    )

    const sameAsLocal = await service.register({
      email: "longlocalname@example.com",
      password: "longlocalname",
    })
    check(
      "registration refuses a password equal to the email local part",
      !sameAsLocal.ok && sameAsLocal.code === "weak_password",
      sameAsLocal
    )

    const verified = await service.verifyEmail({
      token: registered.ok ? registered.emailVerificationToken! : "",
    })
    const userAfterVerify =
      storedUser !== null ? await store.findUserById(storedUser.id) : null

    check(
      "verifyEmail marks the address verified",
      verified.ok && userAfterVerify?.emailVerifiedAt !== null,
      verified
    )
    check(
      "an email verification token is single-use",
      !(await service.verifyEmail({
        token: registered.ok ? registered.emailVerificationToken! : "",
      })).ok
    )

    const expiredStore = new FakeAuthStore()
    const expiredService = createAuthService({
      store: expiredStore,
      now: () => clock.current,
      verifyDummyPassword: async () => {},
      emailVerifyTtlMs: 1_000,
    })
    const expiredRegistration = await expiredService.register({
      email: "expired@example.com",
      password: accountPassword,
    })
    clock.current = new Date(clock.current.getTime() + 2_000)

    const expiredVerify = await expiredService.verifyEmail({
      token: expiredRegistration.ok
        ? expiredRegistration.emailVerificationToken!
        : "",
    })
    check(
      "an expired email verification token is refused",
      !expiredVerify.ok && expiredVerify.code === "invalid_token",
      expiredVerify
    )

    clock.current = new Date("2026-03-01T10:05:00.000Z")

    const wrongLogin = await service.login({
      email: "alice@example.com",
      password: "not the right passphrase",
      ip: "203.0.113.10",
    })
    const dummyBeforeUnknown = dummyVerifyCalls
    const unknownLogin = await service.login({
      email: "nobody@example.com",
      password: "whatever long password",
      ip: "203.0.113.11",
    })

    check(
      "wrong password and unknown email return identical generic errors",
      !wrongLogin.ok &&
        !unknownLogin.ok &&
        wrongLogin.code === "invalid_credentials" &&
        unknownLogin.code === "invalid_credentials" &&
        wrongLogin.error === INVALID_CREDENTIALS_MESSAGE &&
        unknownLogin.error === INVALID_CREDENTIALS_MESSAGE &&
        JSON.stringify(wrongLogin) === JSON.stringify(unknownLogin),
      { wrongLogin, unknownLogin }
    )
    check(
      "an unknown email still runs a dummy password verification",
      dummyVerifyCalls === dummyBeforeUnknown + 1,
      { dummyBeforeUnknown, dummyVerifyCalls }
    )

    const login = await service.login({
      email: "Alice@Example.com",
      password: accountPassword,
      ip: "203.0.113.10",
      userAgent: "unit-test",
    })
    check(
      "a correct password creates a full session by default",
      login.ok &&
        !login.requiresTotp &&
        login.session.pendingTotp === false &&
        login.session.tokenHash === hashToken(login.token) &&
        login.token !== login.session.tokenHash,
      login
    )

    const fullValidation = login.ok
      ? await validateFullSession(store, login.token, { now: clock.current })
      : null
    check("the login session validates as full", fullValidation?.ok === true)

    const logout = await service.logout({ token: login.ok ? login.token : "" })
    const afterLogout = await validateSession(
      store,
      login.ok ? login.token : "",
      { now: clock.current }
    )
    check(
      "logout revokes the session",
      logout.ok &&
        logout.revoked &&
        !afterLogout.ok &&
        afterLogout.reason === "revoked"
    )

    // Password reset
    const preResetLogin = await service.login({
      email: "alice@example.com",
      password: accountPassword,
      ip: "203.0.113.10",
    })
    const resetRequest = await service.requestPasswordReset({
      email: "ALICE@example.com",
    })
    const resetUnknown = await service.requestPasswordReset({
      email: "missing@example.com",
    })

    check(
      "password reset request is uniform but only yields a token for an account",
      resetRequest.ok &&
        typeof resetRequest.resetToken === "string" &&
        resetUnknown.ok &&
        resetUnknown.resetToken === null,
      { resetRequest, resetUnknown }
    )

    const newPassword = "a completely new passphrase"
    const reset = await service.resetPassword({
      token: resetRequest.ok ? resetRequest.resetToken! : "",
      password: newPassword,
    })
    const sessionAfterReset = await validateSession(
      store,
      preResetLogin.ok ? preResetLogin.token : "",
      { now: clock.current }
    )
    const oldPasswordLogin = await service.login({
      email: "alice@example.com",
      password: accountPassword,
      ip: "203.0.113.10",
    })
    const newPasswordLogin = await service.login({
      email: "alice@example.com",
      password: newPassword,
      ip: "203.0.113.10",
    })

    check(
      "resetPassword changes the password and revokes existing sessions",
      reset.ok &&
        !sessionAfterReset.ok &&
        sessionAfterReset.reason === "revoked" &&
        !oldPasswordLogin.ok &&
        newPasswordLogin.ok,
      { reset, sessionAfterReset, oldPasswordLogin, newPasswordLogin }
    )

    const replayedReset = await service.resetPassword({
      token: resetRequest.ok ? resetRequest.resetToken! : "",
      password: "another long passphrase here",
    })
    check(
      "a reset token is single-use",
      !replayedReset.ok && replayedReset.code === "invalid_token",
      replayedReset
    )

    const resetExpiryStore = new FakeAuthStore()
    const resetClock = { current: new Date("2026-03-02T10:00:00.000Z") }
    const resetExpiryService = createAuthService({
      store: resetExpiryStore,
      now: () => resetClock.current,
      verifyDummyPassword: async () => {},
      passwordResetTtlMs: 1_000,
    })
    await resetExpiryService.register({
      email: "reset-expiry@example.com",
      password: accountPassword,
    })
    const shortReset = await resetExpiryService.requestPasswordReset({
      email: "reset-expiry@example.com",
    })
    resetClock.current = new Date(resetClock.current.getTime() + 2_000)
    const expiredReset = await resetExpiryService.resetPassword({
      token: shortReset.ok ? shortReset.resetToken! : "",
      password: newPassword,
    })
    check(
      "an expired reset token is refused",
      !expiredReset.ok && expiredReset.code === "invalid_token",
      expiredReset
    )

    // Password change
    const changeLogin = await service.login({
      email: "alice@example.com",
      password: newPassword,
      ip: "203.0.113.10",
    })
    const changeSessionToken = changeLogin.ok ? changeLogin.token : ""
    const wrongCurrent = await service.changePassword({
      token: changeSessionToken,
      currentPassword: "wrong current password",
      newPassword: "brand new passphrase value",
    })
    check(
      "changePassword checks the current password",
      !wrongCurrent.ok && wrongCurrent.code === "invalid_credentials",
      wrongCurrent
    )

    const changedPassword = "brand new passphrase value"
    const changed = await service.changePassword({
      token: changeSessionToken,
      currentPassword: newPassword,
      newPassword: changedPassword,
    })
    const sessionAfterChange = await validateSession(store, changeSessionToken, {
      now: clock.current,
    })

    check(
      "changePassword updates the password and revokes sessions",
      changed.ok &&
        changed.revokedSessions >= 1 &&
        !sessionAfterChange.ok &&
        sessionAfterChange.reason === "revoked",
      { changed, sessionAfterChange }
    )

    // 2FA challenge state
    const twoFactorEmail = "twofactor@example.com"
    const twoFactorPassword = "two factor passphrase ok"
    await service.register({
      email: twoFactorEmail,
      password: twoFactorPassword,
    })
    const twoFactorUser = await store.findUserByEmail(twoFactorEmail)
    const totpFactorSecret = generateTotpSecret()

    if (twoFactorUser) {
      store.addTotpFactor({
        userId: twoFactorUser.id,
        secretEncrypted: encryptTotpSecret(totpFactorSecret),
        verifiedAt: clock.current,
        createdAt: clock.current,
      })
    }

    const challengeLogin = await service.login({
      email: twoFactorEmail,
      password: twoFactorPassword,
      ip: "203.0.113.20",
    })
    const partialToken = challengeLogin.ok ? challengeLogin.token : ""

    check(
      "an account with a verified TOTP factor gets a pending session",
      challengeLogin.ok &&
        challengeLogin.requiresTotp &&
        challengeLogin.session.pendingTotp === true,
      challengeLogin
    )

    const partialAsFull = await validateFullSession(store, partialToken, {
      now: clock.current,
    })
    check(
      "a partial TOTP session cannot authenticate full/API access",
      !partialAsFull.ok && partialAsFull.reason === "pending_totp",
      partialAsFull
    )

    const partialChange = await service.changePassword({
      token: partialToken,
      currentPassword: twoFactorPassword,
      newPassword: "should not be reachable now",
    })
    check(
      "a partial session is refused for password change",
      !partialChange.ok && partialChange.code === "mfa_required",
      partialChange
    )

    const currentTotpCode = generateTotp(totpFactorSecret, {
      at: clock.current,
    })
    const wrongTotpCode = currentTotpCode === "000000" ? "111111" : "000000"
    const wrongChallenge = await service.completeTotpChallenge({
      token: partialToken,
      code: wrongTotpCode,
    })
    check(
      "a wrong TOTP code does not complete the challenge",
      !wrongChallenge.ok && wrongChallenge.code === "invalid_code",
      wrongChallenge
    )

    const completedChallenge = await service.completeTotpChallenge({
      token: partialToken,
      code: currentTotpCode,
    })
    const partialAfterComplete = await validateSession(store, partialToken, {
      now: clock.current,
    })
    const fullAfterComplete = completedChallenge.ok
      ? await validateFullSession(store, completedChallenge.token, {
          now: clock.current,
        })
      : null

    check(
      "a correct TOTP code rotates the partial session into a full session",
      completedChallenge.ok &&
        completedChallenge.token !== partialToken &&
        completedChallenge.session.pendingTotp === false &&
        !partialAfterComplete.ok &&
        partialAfterComplete.reason === "revoked" &&
        fullAfterComplete?.ok === true,
      { completedChallenge, partialAfterComplete, fullAfterComplete }
    )

    const replayLogin = await service.login({
      email: twoFactorEmail,
      password: twoFactorPassword,
      ip: "203.0.113.20",
    })
    const replayChallenge = await service.completeTotpChallenge({
      token: replayLogin.ok ? replayLogin.token : "",
      code: currentTotpCode,
    })
    check(
      "replaying an accepted TOTP code on a new challenge is rejected",
      !replayChallenge.ok && replayChallenge.code === "invalid_code",
      replayChallenge
    )

    clock.current = new Date(clock.current.getTime() + 30_000)
    const nextTotpCode = generateTotp(totpFactorSecret, { at: clock.current })
    const nextChallenge = await service.completeTotpChallenge({
      token: replayLogin.ok ? replayLogin.token : "",
      code: nextTotpCode,
    })
    check(
      "a newer TOTP step completes the pending challenge",
      nextChallenge.ok && nextChallenge.session.pendingTotp === false,
      nextChallenge
    )

    // Login rate limiting through the service
    const rateStore = new FakeAuthStore()
    const rateClock = { current: new Date("2026-03-03T10:00:00.000Z") }
    const rateService = createAuthService({
      store: rateStore,
      now: () => rateClock.current,
      verifyDummyPassword: async () => {},
      rateLimitPolicy: {
        emailFailureLimit: 2,
        ipFailureLimit: 3,
        baseLockoutMs: 1_000,
        maxLockoutMs: 8_000,
      },
    })

    const firstFail = await rateService.login({
      email: "locked@example.com",
      password: "wrong password one",
      ip: "198.51.100.20",
    })
    const secondFail = await rateService.login({
      email: "locked@example.com",
      password: "wrong password two",
      ip: "198.51.100.20",
    })
    const locked = await rateService.login({
      email: "locked@example.com",
      password: "wrong password three",
      ip: "198.51.100.20",
    })
    check(
      "the service returns rate_limited once the email limit is hit",
      !firstFail.ok &&
        !secondFail.ok &&
        !locked.ok &&
        locked.code === "rate_limited" &&
        (locked.retryAfterSeconds ?? 0) >= 1,
      { firstFail, secondFail, locked }
    )

    rateClock.current = new Date(rateClock.current.getTime() + 1_000)
    const afterLockout = await rateService.login({
      email: "locked@example.com",
      password: "wrong password four",
      ip: "198.51.100.20",
    })
    check(
      "the service allows attempts again after the lockout window",
      !afterLockout.ok && afterLockout.code === "invalid_credentials",
      afterLockout
    )

    for (const index of [1, 2, 3]) {
      await rateService.login({
        email: `ip-user-${index}@example.com`,
        password: "wrong password",
        ip: "198.51.100.21",
      })
    }
    const ipBlocked = await rateService.login({
      email: "ip-user-4@example.com",
      password: "wrong password",
      ip: "198.51.100.21",
    })
    check(
      "the service blocks a source IP after failures across emails",
      !ipBlocked.ok && ipBlocked.code === "rate_limited",
      ipBlocked
    )

    // Rehash on login
    const rehashStore = new FakeAuthStore()
    const rehashService = createAuthService({
      store: rehashStore,
      now: () => rateClock.current,
      verifyDummyPassword: async () => {},
      passwordNeedsRehash: () => true,
    })
    await rehashService.register({
      email: "rehash@example.com",
      password: "rehash passphrase here",
    })
    const rehashLogin = await rehashService.login({
      email: "rehash@example.com",
      password: "rehash passphrase here",
      ip: "203.0.113.30",
    })
    const rehashUser = await rehashStore.findUserByEmail("rehash@example.com")
    check(
      "a login through a stale hash rewrites it with the current policy",
      rehashLogin.ok &&
        rehashUser !== null &&
        !passwordNeedsRehash(rehashUser.passwordHash),
      { rehashLogin, rehashUser }
    )

    // Sanity check the exported default policy still has sane values.
    check(
      "the default rate-limit policy is bounded",
      DEFAULT_LOGIN_RATE_LIMIT.emailFailureLimit > 0 &&
        DEFAULT_LOGIN_RATE_LIMIT.ipFailureLimit >
          DEFAULT_LOGIN_RATE_LIMIT.emailFailureLimit
    )

    // Keep an explicit type check that the fake store really satisfies the
    // production interface, even though it is already used above.
    const storeAsInterface: AuthStore = store
    const dbClientShape: QueryClient = {
      async query() {
        return { rows: [] }
      },
    }
    check(
      "the fake store and QueryClient interfaces are available for tests",
      storeAsInterface !== null && typeof dbClientShape.query === "function"
    )
    await query(dbClientShape, "select 1")
  } finally {
    setEnv("AUTH_TOTP_ENCRYPTION_KEY", originalTotpKey)
    setEnv("AUTH_SESSION_TTL_DAYS", originalSessionTtl)
    setEnv("NODE_ENV", originalNodeEnv)
  }

  finish("auth")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
