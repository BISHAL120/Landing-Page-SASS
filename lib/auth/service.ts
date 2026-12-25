import { query, queryOne, type QueryClient } from "../db/query"
import {
  hashPassword as defaultHashPassword,
  passwordNeedsRehash as defaultPasswordNeedsRehash,
  validatePassword,
  verifyDummyPassword as defaultVerifyDummyPassword,
  verifyPassword as defaultVerifyPassword,
} from "./passwords"
import {
  enforceLoginRateLimit,
  type ListLoginAttemptsQuery,
  type LoginAttemptRecord,
  type RateLimitDecision,
  type RateLimitPolicy,
} from "./rate-limit"
import { decryptTotpSecret as defaultDecryptTotpSecret } from "./secret-box"
import {
  createPgSessionStore,
  createSession,
  revokeAllSessions,
  revokeSession,
  rotateSession,
  validateFullSession,
  validateSession,
  type SessionRecord,
  type SessionStore,
} from "./sessions"
import { generateToken, hashToken } from "./tokens"
import { verifyTotp, type TotpReplayGuard } from "./totp"

/**
 * Authentication service: registration, login, verification, reset and 2FA.
 *
 * The flows operate against an injected AuthStore so unit tests use an
 * in-memory fake and no database. `createPgAuthStore` supplies the Postgres
 * implementation over lib/db/query; callers run it inside
 * `withServiceTransaction` so RLS sees app.actor = 'service'.
 *
 * Security invariants held here:
 * - login never distinguishes an unknown email from a wrong password, and
 *   unknown emails still pay for a dummy Argon2 verification so timing matches;
 * - email verification and reset tokens are single-use and expire;
 * - password reset and password change revoke every existing session;
 * - an account with a verified TOTP factor gets a pending session after the
 *   password step, and that partial session is refused by full-session
 *   validation until the code is verified.
 */

const DEFAULT_EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000
const DEFAULT_PASSWORD_RESET_TTL_MS = 60 * 60 * 1000

export const INVALID_CREDENTIALS_MESSAGE = "Incorrect email or password."
export const INVALID_TOKEN_MESSAGE = "This link is invalid or has expired."
export const RATE_LIMITED_MESSAGE = "Too many attempts. Please try again later."
export const INVALID_CODE_MESSAGE =
  "That code is not valid. Check your authenticator app and try again."
export const SESSION_EXPIRED_MESSAGE =
  "Your session has expired. Sign in again."
export const MFA_REQUIRED_MESSAGE =
  "Verify your two-factor code before continuing."

export type AuthUser = {
  id: string
  email: string
  passwordHash: string
  emailVerifiedAt: Date | null
  isPlatformAdmin: boolean
  createdAt: Date
  updatedAt: Date
}

export type AuthTokenPurpose = "email_verify" | "password_reset"

export type AuthTokenRecord = {
  id: string
  userId: string
  purpose: AuthTokenPurpose
  tokenHash: string
  expiresAt: Date
  usedAt: Date | null
  createdAt: Date
}

export type TotpFactorRecord = {
  id: string
  userId: string
  secretEncrypted: string
  verifiedAt: Date | null
  lastUsedStep: number | null
  createdAt: Date
}

export interface AuthStore extends SessionStore {
  findUserByEmail(emailLower: string): Promise<AuthUser | null>
  findUserById(userId: string): Promise<AuthUser | null>
  /** Returns null when the email already exists (unique conflict). */
  createUser(input: {
    email: string
    passwordHash: string
    fullName?: string | null
    phone?: string | null
    createdAt: Date
  }): Promise<AuthUser | null>
  updateUserPassword(
    userId: string,
    passwordHash: string,
    updatedAt: Date
  ): Promise<void>
  markUserEmailVerified(userId: string, verifiedAt: Date): Promise<void>

  insertAuthToken(input: {
    userId: string
    purpose: AuthTokenPurpose
    tokenHash: string
    expiresAt: Date
    createdAt: Date
  }): Promise<AuthTokenRecord>
  findAuthTokenByHash(tokenHash: string): Promise<AuthTokenRecord | null>
  /** Must return true only when this call marked an unused row used. */
  markAuthTokenUsed(tokenId: string, usedAt: Date): Promise<boolean>

  listLoginAttempts(query: ListLoginAttemptsQuery): Promise<LoginAttemptRecord[]>
  recordLoginAttempt(attempt: LoginAttemptRecord): Promise<void>

  findVerifiedTotpFactor(userId: string): Promise<TotpFactorRecord | null>
  getTotpLastUsedStep(factorId: string): Promise<number | null>
  setTotpLastUsedStep(factorId: string, step: number): Promise<void>
}

export type AuthServiceDependencies = {
  store: AuthStore
  now?: () => Date
  hashPassword?: (password: string) => Promise<string>
  verifyPassword?: (password: string, hash: string) => Promise<boolean>
  verifyDummyPassword?: (password: string) => Promise<void>
  passwordNeedsRehash?: (hash: string) => boolean
  decryptTotpSecret?: (payload: string) => string
  emailVerifyTtlMs?: number
  passwordResetTtlMs?: number
  rateLimitPolicy?: Partial<RateLimitPolicy>
  totpWindow?: number
  totpDigits?: number
  totpPeriod?: number
}

export type AuthErrorCode =
  | "invalid_input"
  | "weak_password"
  | "invalid_credentials"
  | "rate_limited"
  | "invalid_token"
  | "session_expired"
  | "mfa_required"
  | "invalid_code"
  | "not_authenticated"

export type AuthFailure = {
  ok: false
  code: AuthErrorCode
  error: string
  retryAfterSeconds?: number
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

function invalidCredentials(): AuthFailure {
  // One shape and one message for both "no such account" and "wrong password".
  return {
    ok: false,
    code: "invalid_credentials",
    error: INVALID_CREDENTIALS_MESSAGE,
  }
}

function invalidToken(): AuthFailure {
  return { ok: false, code: "invalid_token", error: INVALID_TOKEN_MESSAGE }
}

function rateLimited(decision: RateLimitDecision): AuthFailure {
  return {
    ok: false,
    code: "rate_limited",
    error: RATE_LIMITED_MESSAGE,
    retryAfterSeconds: Math.max(1, Math.ceil(decision.retryAfterMs / 1000)),
  }
}

function sessionFailure(
  reason: "missing" | "expired" | "revoked" | "pending_totp"
): AuthFailure {
  if (reason === "pending_totp") {
    return { ok: false, code: "mfa_required", error: MFA_REQUIRED_MESSAGE }
  }

  return { ok: false, code: "session_expired", error: SESSION_EXPIRED_MESSAGE }
}

export type RegisterInput = {
  email: string
  password: string
  fullName?: string | null
  /** Normalised +880 mobile from signup; stored on the profile. */
  phone?: string | null
}

export type RegisterResult =
  | { ok: true; emailVerificationToken: string | null }
  | AuthFailure

export type LoginInput = {
  email: string
  password: string
  userAgent?: string | null
  ip?: string | null
}

export type LoginResult =
  | {
      ok: true
      requiresTotp: boolean
      token: string
      session: SessionRecord
      user: AuthUser
    }
  | AuthFailure

export type LogoutResult = { ok: true; revoked: boolean }

export type VerifyEmailResult =
  | { ok: true; userId: string }
  | AuthFailure

export type RequestPasswordResetResult =
  | { ok: true; resetToken: string | null }
  | AuthFailure

export type ResetPasswordResult =
  | { ok: true; userId: string }
  | AuthFailure

export type ChangePasswordInput = {
  token: string
  currentPassword: string
  newPassword: string
}

export type ChangePasswordResult =
  | { ok: true; revokedSessions: number }
  | AuthFailure

export type CompleteTotpChallengeResult =
  | { ok: true; token: string; session: SessionRecord }
  | AuthFailure

export type AuthService = {
  register(input: RegisterInput): Promise<RegisterResult>
  login(input: LoginInput): Promise<LoginResult>
  logout(input: { token: string }): Promise<LogoutResult>
  verifyEmail(input: { token: string }): Promise<VerifyEmailResult>
  requestPasswordReset(input: { email: string }): Promise<RequestPasswordResetResult>
  resetPassword(input: {
    token: string
    password: string
  }): Promise<ResetPasswordResult>
  changePassword(input: ChangePasswordInput): Promise<ChangePasswordResult>
  completeTotpChallenge(input: {
    token: string
    code: string
  }): Promise<CompleteTotpChallengeResult>
}

export function createAuthService(
  dependencies: AuthServiceDependencies
): AuthService {
  const store = dependencies.store
  const now = dependencies.now ?? (() => new Date())
  const hashPassword = dependencies.hashPassword ?? defaultHashPassword
  const verifyPassword = dependencies.verifyPassword ?? defaultVerifyPassword
  const verifyDummyPassword =
    dependencies.verifyDummyPassword ?? defaultVerifyDummyPassword
  const passwordNeedsRehash =
    dependencies.passwordNeedsRehash ?? defaultPasswordNeedsRehash
  const decryptTotpSecret =
    dependencies.decryptTotpSecret ?? defaultDecryptTotpSecret
  const emailVerifyTtlMs =
    dependencies.emailVerifyTtlMs ?? DEFAULT_EMAIL_VERIFY_TTL_MS
  const passwordResetTtlMs =
    dependencies.passwordResetTtlMs ?? DEFAULT_PASSWORD_RESET_TTL_MS
  const rateLimitPolicy = dependencies.rateLimitPolicy
  const totpWindow = dependencies.totpWindow ?? 1
  const totpDigits = dependencies.totpDigits ?? 6
  const totpPeriod = dependencies.totpPeriod ?? 30

  async function recordAttempt(
    emailLower: string,
    ip: string | null,
    success: boolean,
    at: Date
  ): Promise<void> {
    await store.recordLoginAttempt({
      emailLower,
      ip,
      success,
      createdAt: at,
    })
  }

  async function checkLoginLimit(
    emailLower: string,
    ip: string | null,
    at: Date
  ): Promise<RateLimitDecision> {
    return enforceLoginRateLimit(
      (query) => store.listLoginAttempts(query),
      { emailLower, ip, now: at, policy: rateLimitPolicy }
    )
  }

  return {
    async register(input) {
      const email = normalizeEmail(input.email)

      if (!isPlausibleEmail(email)) {
        return {
          ok: false,
          code: "invalid_input",
          error: "Enter a valid email address.",
        }
      }

      const policy = validatePassword(input.password, email)

      if (!policy.ok) {
        return {
          ok: false,
          code: "weak_password",
          error: policy.errors.join(" "),
        }
      }

      const at = now()
      const fullName =
        typeof input.fullName === "string" ? input.fullName.trim() || null : null
      // Hash even if the address turns out to exist, so registration timing
      // does not report whether an account is already present.
      const passwordHash = await hashPassword(input.password)
      const created = await store.createUser({
        email,
        passwordHash,
        fullName,
        phone: input.phone ?? null,
        createdAt: at,
      })

      if (!created) {
        // Uniform success: the caller may still return the same response to the
        // browser, and must not leak whether the address was taken.
        return { ok: true, emailVerificationToken: null }
      }

      const token = generateToken()
      await store.insertAuthToken({
        userId: created.id,
        purpose: "email_verify",
        tokenHash: hashToken(token),
        expiresAt: new Date(at.getTime() + emailVerifyTtlMs),
        createdAt: at,
      })

      return { ok: true, emailVerificationToken: token }
    },

    async login(input) {
      const emailLower = normalizeEmail(input.email)
      const ip = input.ip ?? null
      const at = now()

      const decision = await checkLoginLimit(emailLower, ip, at)

      if (!decision.allowed) {
        return rateLimited(decision)
      }

      const user = await store.findUserByEmail(emailLower)

      if (!user) {
        // Unknown account: run a real Argon2 verification against a dummy hash
        // so the response time does not separate it from a wrong password.
        await verifyDummyPassword(input.password)
        await recordAttempt(emailLower, ip, false, at)
        return invalidCredentials()
      }

      const passwordOk = await verifyPassword(input.password, user.passwordHash)

      if (!passwordOk) {
        await recordAttempt(emailLower, ip, false, at)
        return invalidCredentials()
      }

      if (passwordNeedsRehash(user.passwordHash)) {
        const upgraded = await hashPassword(input.password)
        await store.updateUserPassword(user.id, upgraded, at)
        user.passwordHash = upgraded
        user.updatedAt = at
      }

      const factor = await store.findVerifiedTotpFactor(user.id)
      const requiresTotp = factor !== null && factor.verifiedAt !== null

      const created = await createSession(store, {
        userId: user.id,
        now: at,
        pendingTotp: requiresTotp,
        userAgent: input.userAgent ?? null,
        ip,
      })

      await recordAttempt(emailLower, ip, true, at)

      return {
        ok: true,
        requiresTotp,
        token: created.token,
        session: created.session,
        user,
      }
    },

    async logout(input) {
      const revoked = await revokeSession(store, input.token, now())
      return { ok: true, revoked }
    },

    async verifyEmail(input) {
      const at = now()

      if (!input.token) {
        return invalidToken()
      }

      const record = await store.findAuthTokenByHash(hashToken(input.token))

      if (
        !record ||
        record.purpose !== "email_verify" ||
        record.usedAt !== null ||
        record.expiresAt.getTime() <= at.getTime()
      ) {
        return invalidToken()
      }

      const marked = await store.markAuthTokenUsed(record.id, at)

      if (!marked) {
        return invalidToken()
      }

      await store.markUserEmailVerified(record.userId, at)
      return { ok: true, userId: record.userId }
    },

    async requestPasswordReset(input) {
      const emailLower = normalizeEmail(input.email)

      if (!isPlausibleEmail(emailLower)) {
        return { ok: true, resetToken: null }
      }

      const at = now()
      const user = await store.findUserByEmail(emailLower)

      if (!user) {
        // Always report success; only the server-side caller sees whether a
        // message actually needs to be sent.
        return { ok: true, resetToken: null }
      }

      const token = generateToken()
      await store.insertAuthToken({
        userId: user.id,
        purpose: "password_reset",
        tokenHash: hashToken(token),
        expiresAt: new Date(at.getTime() + passwordResetTtlMs),
        createdAt: at,
      })

      return { ok: true, resetToken: token }
    },

    async resetPassword(input) {
      const at = now()

      if (!input.token) {
        return invalidToken()
      }

      const record = await store.findAuthTokenByHash(hashToken(input.token))

      if (
        !record ||
        record.purpose !== "password_reset" ||
        record.usedAt !== null ||
        record.expiresAt.getTime() <= at.getTime()
      ) {
        return invalidToken()
      }

      const user = await store.findUserById(record.userId)

      if (!user) {
        return invalidToken()
      }

      const policy = validatePassword(input.password, user.email)

      if (!policy.ok) {
        return {
          ok: false,
          code: "weak_password",
          error: policy.errors.join(" "),
        }
      }

      const passwordHash = await hashPassword(input.password)
      const marked = await store.markAuthTokenUsed(record.id, at)

      if (!marked) {
        return invalidToken()
      }

      await store.updateUserPassword(user.id, passwordHash, at)
      await revokeAllSessions(store, user.id, { now: at })

      return { ok: true, userId: user.id }
    },

    async changePassword(input) {
      const at = now()
      const validated = await validateFullSession(store, input.token, {
        now: at,
      })

      if (!validated.ok) {
        return sessionFailure(validated.reason)
      }

      const user = await store.findUserById(validated.session.userId)

      if (!user) {
        return {
          ok: false,
          code: "not_authenticated",
          error: SESSION_EXPIRED_MESSAGE,
        }
      }

      const currentOk = await verifyPassword(
        input.currentPassword,
        user.passwordHash
      )

      if (!currentOk) {
        return {
          ok: false,
          code: "invalid_credentials",
          error: "Current password is incorrect.",
        }
      }

      const policy = validatePassword(input.newPassword, user.email)

      if (!policy.ok) {
        return {
          ok: false,
          code: "weak_password",
          error: policy.errors.join(" "),
        }
      }

      const passwordHash = await hashPassword(input.newPassword)
      await store.updateUserPassword(user.id, passwordHash, at)
      const revokedSessions = await revokeAllSessions(store, user.id, {
        now: at,
      })

      return { ok: true, revokedSessions }
    },

    async completeTotpChallenge(input) {
      const at = now()
      const validated = await validateSession(store, input.token, {
        now: at,
      })

      if (!validated.ok) {
        return sessionFailure(validated.reason)
      }

      const session = validated.session

      if (!session.pendingTotp) {
        return {
          ok: false,
          code: "invalid_input",
          error: "Two-factor verification is not pending for this session.",
        }
      }

      const user = await store.findUserById(session.userId)

      if (!user) {
        return sessionFailure("missing")
      }

      const emailLower = normalizeEmail(user.email)
      const decision = await checkLoginLimit(emailLower, session.ip, at)

      if (!decision.allowed) {
        return rateLimited(decision)
      }

      const factor = await store.findVerifiedTotpFactor(user.id)

      if (!factor || factor.verifiedAt === null) {
        return { ok: false, code: "invalid_code", error: INVALID_CODE_MESSAGE }
      }

      let secret: string

      try {
        secret = decryptTotpSecret(factor.secretEncrypted)
      } catch {
        // Treat an unreadable secret as a failed challenge rather than
        // disclosing key/configuration detail to the caller.
        return { ok: false, code: "invalid_code", error: INVALID_CODE_MESSAGE }
      }

      const replayGuard: TotpReplayGuard = {
        getLastUsedStep: () => store.getTotpLastUsedStep(factor.id),
        setLastUsedStep: (step) => store.setTotpLastUsedStep(factor.id, step),
      }

      const verified = await verifyTotp(secret, input.code, {
        at,
        window: totpWindow,
        digits: totpDigits,
        period: totpPeriod,
        replayGuard,
      })

      if (!verified.ok) {
        await recordAttempt(emailLower, session.ip, false, at)
        return { ok: false, code: "invalid_code", error: INVALID_CODE_MESSAGE }
      }

      await recordAttempt(emailLower, session.ip, true, at)

      // Passing 2FA is a privilege change: rotate the token and drop the
      // pending flag so the old partial token cannot be reused.
      const rotated = await rotateSession(store, input.token, {
        now: at,
        pendingTotp: false,
      })

      if (!rotated.ok) {
        return sessionFailure(rotated.reason)
      }

      return { ok: true, token: rotated.token, session: rotated.session }
    },
  }
}

// ---------------------------------------------------------------------------
// Postgres AuthStore
// ---------------------------------------------------------------------------

type AuthUserRow = {
  id: string
  email: string
  password_hash: string
  email_verified_at: Date | string | null
  is_platform_admin: boolean
  created_at: Date | string
  updated_at: Date | string
}

type AuthTokenRow = {
  id: string
  user_id: string
  purpose: AuthTokenPurpose
  token_hash: string
  expires_at: Date | string
  used_at: Date | string | null
  created_at: Date | string
}

type TotpFactorRow = {
  id: string
  user_id: string
  secret_encrypted: string
  verified_at: Date | string | null
  last_used_step: string | number | null
  created_at: Date | string
}

type LoginAttemptRow = {
  email_lower: string
  ip: string | null
  success: boolean
  created_at: Date | string
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

function toNullableDate(value: Date | string | null): Date | null {
  return value === null ? null : toDate(value)
}

const AUTH_USER_COLUMNS = `
  id, email, password_hash, email_verified_at, is_platform_admin,
  created_at, updated_at
`

function mapAuthUserRow(row: AuthUserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    emailVerifiedAt: toNullableDate(row.email_verified_at),
    isPlatformAdmin: row.is_platform_admin,
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  }
}

function mapAuthTokenRow(row: AuthTokenRow): AuthTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    purpose: row.purpose,
    tokenHash: row.token_hash,
    expiresAt: toDate(row.expires_at),
    usedAt: toNullableDate(row.used_at),
    createdAt: toDate(row.created_at),
  }
}

function mapTotpFactorRow(row: TotpFactorRow): TotpFactorRecord {
  return {
    id: row.id,
    userId: row.user_id,
    secretEncrypted: row.secret_encrypted,
    verifiedAt: toNullableDate(row.verified_at),
    lastUsedStep:
      row.last_used_step === null ? null : Number(row.last_used_step),
    createdAt: toDate(row.created_at),
  }
}

/**
 * Postgres-backed AuthStore. Callers must wrap multi-step flows in a
 * transaction (`withServiceTransaction`) so a token claim, password write and
 * session revocation commit or roll back together.
 */
export function createPgAuthStore(client: QueryClient): AuthStore {
  const sessions = createPgSessionStore(client)

  return {
    ...sessions,

    async findUserByEmail(emailLower) {
      const row = await queryOne<AuthUserRow>(
        client,
        `select ${AUTH_USER_COLUMNS}
         from public.auth_users
         where lower(email) = $1`,
        [emailLower]
      )

      return row ? mapAuthUserRow(row) : null
    },

    async findUserById(userId) {
      const row = await queryOne<AuthUserRow>(
        client,
        `select ${AUTH_USER_COLUMNS}
         from public.auth_users
         where id = $1`,
        [userId]
      )

      return row ? mapAuthUserRow(row) : null
    },

    async createUser(input) {
      // ON CONFLICT DO NOTHING covers the lower(email) unique index without
      // aborting the surrounding transaction on a duplicate registration.
      const row = await queryOne<AuthUserRow>(
        client,
        `insert into public.auth_users (
           email, password_hash, created_at, updated_at
         )
         values ($1, $2, $3, $3)
         on conflict do nothing
         returning ${AUTH_USER_COLUMNS}`,
        [input.email, input.passwordHash, input.createdAt]
      )

      if (!row) {
        return null
      }

      // Replaces the old auth.users handle_new_user trigger: the profile row is
      // created in the same transaction. ON CONFLICT DO NOTHING covers both the
      // primary key and the lower(email) unique index.
      await query(
        client,
        `insert into public.profiles (id, email, full_name, phone)
         values ($1, $2, $3, $4)
         on conflict do nothing`,
        [row.id, row.email, input.fullName ?? null, input.phone ?? null]
      )

      return mapAuthUserRow(row)
    },

    async updateUserPassword(userId, passwordHash, updatedAt) {
      await query(
        client,
        `update public.auth_users
         set password_hash = $2, updated_at = $3
         where id = $1`,
        [userId, passwordHash, updatedAt]
      )
    },

    async markUserEmailVerified(userId, verifiedAt) {
      await query(
        client,
        `update public.auth_users
         set email_verified_at = coalesce(email_verified_at, $2),
             updated_at = $2
         where id = $1`,
        [userId, verifiedAt]
      )
    },

    async insertAuthToken(input) {
      const row = await queryOne<AuthTokenRow>(
        client,
        `insert into public.auth_tokens (
           user_id, purpose, token_hash, expires_at, created_at
         )
         values ($1, $2, $3, $4, $5)
         returning id, user_id, purpose, token_hash, expires_at, used_at, created_at`,
        [
          input.userId,
          input.purpose,
          input.tokenHash,
          input.expiresAt,
          input.createdAt,
        ]
      )

      if (!row) {
        throw new Error("Auth token insert returned no row.")
      }

      return mapAuthTokenRow(row)
    },

    async findAuthTokenByHash(tokenHash) {
      const row = await queryOne<AuthTokenRow>(
        client,
        `select id, user_id, purpose, token_hash, expires_at, used_at, created_at
         from public.auth_tokens
         where token_hash = $1`,
        [tokenHash]
      )

      return row ? mapAuthTokenRow(row) : null
    },

    async markAuthTokenUsed(tokenId, usedAt) {
      const rows = await query<{ id: string }>(
        client,
        `update public.auth_tokens
         set used_at = $2
         where id = $1 and used_at is null and expires_at > $2
         returning id`,
        [tokenId, usedAt]
      )

      return rows.length > 0
    },

    async listLoginAttempts(input) {
      const rows = await query<LoginAttemptRow>(
        client,
        `select email_lower, ip, success, created_at
         from public.auth_login_attempts
         where created_at >= $3
           and (
             email_lower = $1
             or ($2::text is not null and ip = ($2::text)::inet)
           )
         order by created_at asc
         limit 500`,
        [input.emailLower, input.ip, input.since]
      )

      return rows.map((row) => ({
        emailLower: row.email_lower,
        ip: row.ip,
        success: row.success,
        createdAt: toDate(row.created_at),
      }))
    },

    async recordLoginAttempt(attempt) {
      await query(
        client,
        `insert into public.auth_login_attempts (
           email_lower, ip, success, created_at
         )
         values ($1, $2::inet, $3, $4)`,
        [attempt.emailLower, attempt.ip, attempt.success, attempt.createdAt]
      )
    },

    async findVerifiedTotpFactor(userId) {
      const row = await queryOne<TotpFactorRow>(
        client,
        `select id, user_id, secret_encrypted, verified_at,
                last_used_step, created_at
         from public.auth_totp_factors
         where user_id = $1 and verified_at is not null
         order by created_at desc
         limit 1`,
        [userId]
      )

      return row ? mapTotpFactorRow(row) : null
    },

    async getTotpLastUsedStep(factorId) {
      const row = await queryOne<{ last_used_step: string | number | null }>(
        client,
        `select last_used_step
         from public.auth_totp_factors
         where id = $1`,
        [factorId]
      )

      if (!row || row.last_used_step === null) {
        return null
      }

      return Number(row.last_used_step)
    },

    async setTotpLastUsedStep(factorId, step) {
      // greatest keeps the stored step monotonic if two verifications race.
      await query(
        client,
        `update public.auth_totp_factors
         set last_used_step = greatest(coalesce(last_used_step, -1), $2)
         where id = $1`,
        [factorId, step]
      )
    },
  }
}
