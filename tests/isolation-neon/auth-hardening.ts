/**
 * Own-auth hardening against real SQL (PGlite).
 *
 * The unit suites use in-memory fakes; this suite exercises the Postgres stores,
 * RLS policies and transaction-local actor claims: session tampering/expiry/
 * revocation, single-use reset tokens and expiry, single-use TOTP recovery
 * codes, login rate-limit lockout, and the rule that a user actor cannot read
 * or rewrite another account's auth rows (or promote themselves).
 */
import {
  asQueryClient,
  attempt,
  createChecker,
  expectCode,
  withIsolationDb,
  type HarnessClient,
  type IsolationDb,
} from "./harness.ts"
import {
  createAuthService,
  createPgAuthStore,
  type AuthServiceDependencies,
  type AuthUser,
} from "../../lib/auth/service.ts"
import {
  createPgSessionStore,
  createSession,
  revokeAllSessions,
  revokeSession,
  validateFullSession,
  validateSession,
} from "../../lib/auth/sessions.ts"
import { hashToken } from "../../lib/auth/tokens.ts"
import {
  consumeRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  type RecoveryCodeStore,
} from "../../lib/auth/totp.ts"

const { check, finish } = createChecker()

const PASSWORD = "a sufficiently long passphrase"
const NEW_PASSWORD = "a completely new passphrase"
const CREATED_AT = new Date("2026-12-25T10:00:00.000Z")

const fastHash = async (password: string) => `test-hash:${password}`
const fastVerify = async (password: string, hash: string) =>
  hash === `test-hash:${password}`

function withAuthService<T>(
  db: IsolationDb,
  now: () => Date,
  overrides: Partial<AuthServiceDependencies>,
  run: (
    service: ReturnType<typeof createAuthService>,
    store: ReturnType<typeof createPgAuthStore>,
    client: HarnessClient
  ) => Promise<T>
): Promise<T> {
  return db.service(async (client) => {
    const store = createPgAuthStore(asQueryClient(client))
    const service = createAuthService({
      store,
      now,
      hashPassword: fastHash,
      verifyPassword: fastVerify,
      verifyDummyPassword: async () => {},
      passwordNeedsRehash: () => false,
      ...overrides,
    })

    return run(service, store, client)
  })
}

async function createUser(
  db: IsolationDb,
  email: string
): Promise<AuthUser> {
  return db.service(async (client) => {
    const store = createPgAuthStore(asQueryClient(client))
    const user = await store.createUser({
      email,
      passwordHash: await fastHash(PASSWORD),
      fullName: email.split("@")[0] ?? null,
      createdAt: CREATED_AT,
    })

    if (!user) throw new Error(`Could not create ${email}`)
    return user
  })
}

function tamperToken(token: string): string {
  const first = token[0] === "A" ? "B" : "A"
  return `${first}${token.slice(1)}`
}

function sqlRecoveryStore(client: HarnessClient): RecoveryCodeStore {
  return {
    async listRecoveryCodes(userId) {
      const result = await client.query(
        `select id::text as id, code_hash, used_at
         from public.auth_recovery_codes
         where user_id = $1`,
        [userId]
      )

      return (
        result.rows as Array<{
          id: string
          code_hash: string
          used_at: Date | string | null
        }>
      ).map((row) => ({
        id: row.id,
        codeHash: row.code_hash,
        usedAt: row.used_at === null ? null : new Date(row.used_at),
      }))
    },

    async markRecoveryCodeUsed(id, usedAt) {
      const result = await client.query(
        `update public.auth_recovery_codes
         set used_at = $2
         where id = $1 and used_at is null
         returning id`,
        [id, usedAt]
      )

      return result.rows.length > 0
    },
  }
}

withIsolationDb(async (db) => {
  // -------------------------------------------------------------------------
  // Sessions: tampering, expiry, revocation, pending 2FA and RLS
  // -------------------------------------------------------------------------

  const clock = new Date("2026-12-25T10:00:00.000Z")
  const alice = await createUser(db, "auth-hardening-alice@example.com")
  const bob = await createUser(db, "auth-hardening-bob@example.com")

  const created = await db.service(async (client) =>
    createSession(createPgSessionStore(asQueryClient(client)), {
      userId: alice.id,
      now: clock,
      ttlDays: 1,
      userAgent: "hardening-test",
      ip: "203.0.113.40",
    })
  )

  const storedRow = await db.one<{
    token_hash: string
    expires_at: Date | string
    revoked_at: Date | string | null
  }>(
    `select token_hash, expires_at, revoked_at
     from public.auth_sessions where id = $1`,
    [created.session.id]
  )

  check(
    "a session stores only the token hash and its real expiry",
    storedRow?.token_hash === hashToken(created.token) &&
      storedRow.token_hash !== created.token &&
      !storedRow.token_hash.includes(created.token) &&
      new Date(storedRow.expires_at).getTime() ===
        clock.getTime() + 24 * 60 * 60 * 1000,
    storedRow
  )

  const validate = (token: string, at: Date, full = false) =>
    db.service(async (client) => {
      const store = createPgSessionStore(asQueryClient(client))
      return full
        ? validateFullSession(store, token, { now: at })
        : validateSession(store, token, { now: at })
    })

  const live = await validate(created.token, new Date(clock.getTime() + 60_000))
  check("a live session validates against the real store", live.ok, live)

  const tampered = await validate(
    tamperToken(created.token),
    new Date(clock.getTime() + 60_000)
  )
  check(
    "a tampered session token is rejected as missing",
    !tampered.ok && tampered.reason === "missing",
    tampered
  )

  const expired = await validate(
    created.token,
    new Date(clock.getTime() + 25 * 60 * 60 * 1000)
  )
  check(
    "an expired session is refused at expiry boundary and beyond",
    !expired.ok &&
      expired.reason === "expired" &&
      !(
        await validate(created.token, new Date(clock.getTime() + 24 * 60 * 60 * 1000))
      ).ok,
    expired
  )

  const pending = await db.service(async (client) =>
    createSession(createPgSessionStore(asQueryClient(client)), {
      userId: alice.id,
      now: clock,
      ttlDays: 1,
      pendingTotp: true,
    })
  )
  const pendingAny = await validate(pending.token, clock)
  const pendingFull = await validate(pending.token, clock, true)
  check(
    "a pending-TOTP session is only valid as a partial session",
    pendingAny.ok &&
      pendingAny.session.pendingTotp === true &&
      !pendingFull.ok &&
      pendingFull.reason === "pending_totp",
    { pendingAny, pendingFull }
  )

  const toRevoke = await db.service(async (client) =>
    createSession(createPgSessionStore(asQueryClient(client)), {
      userId: alice.id,
      now: clock,
      ttlDays: 1,
    })
  )
  const revoked = await db.service(async (client) =>
    revokeSession(
      createPgSessionStore(asQueryClient(client)),
      toRevoke.token,
      new Date(clock.getTime() + 1_000)
    )
  )
  const afterRevoke = await validate(
    toRevoke.token,
    new Date(clock.getTime() + 2_000)
  )
  check(
    "revoking a session invalidates its token immediately",
    revoked && !afterRevoke.ok && afterRevoke.reason === "revoked",
    { revoked, afterRevoke }
  )

  const sibling = await db.service(async (client) =>
    createSession(createPgSessionStore(asQueryClient(client)), {
      userId: alice.id,
      now: clock,
      ttlDays: 1,
    })
  )
  const bobSession = await db.service(async (client) =>
    createSession(createPgSessionStore(asQueryClient(client)), {
      userId: bob.id,
      now: clock,
      ttlDays: 1,
    })
  )
  const revokedAll = await db.service(async (client) =>
    revokeAllSessions(createPgSessionStore(asQueryClient(client)), alice.id, {
      now: new Date(clock.getTime() + 3_000),
    })
  )
  const siblingAfter = await validate(
    sibling.token,
    new Date(clock.getTime() + 4_000)
  )
  const bobAfter = await validate(
    bobSession.token,
    new Date(clock.getTime() + 4_000)
  )
  check(
    "revokeAllSessions revokes only the target user's sessions",
    revokedAll >= 1 &&
      !siblingAfter.ok &&
      siblingAfter.reason === "revoked" &&
      bobAfter.ok,
    { revokedAll, siblingAfter, bobAfter }
  )

  const bobReadsAliceSessions = await db.user(
    bob.id,
    undefined,
    async (client) => {
      const result = await client.query(
        "select id from public.auth_sessions where user_id = $1",
        [alice.id]
      )
      return result.rows
    }
  )
  check(
    "RLS hides one user's auth sessions from another user actor",
    bobReadsAliceSessions.length === 0,
    bobReadsAliceSessions
  )

  const forgedSessionInsert = await attempt(() =>
    db.user(alice.id, undefined, async (client) => {
      await client.query(
        `insert into public.auth_sessions (user_id, token_hash, expires_at)
         values ($1, 'forged-session-hash', now() + interval '1 day')`,
        [alice.id]
      )
    })
  )
  check(
    "a user actor cannot insert a session row directly",
    !forgedSessionInsert.ok,
    forgedSessionInsert
  )

  const sessionTamper = await attempt(() =>
    db.user(alice.id, undefined, async (client) => {
      const result = await client.query(
        `update public.auth_sessions
         set expires_at = now() + interval '10 years', revoked_at = null
         where id = $1`,
        [sibling.session.id]
      )
      return result.rowCount
    })
  )
  const tamperedSessionRow = await db.one<{ revoked_at: Date | string | null }>(
    "select revoked_at from public.auth_sessions where id = $1",
    [sibling.session.id]
  )
  check(
    "a user actor cannot rewrite session expiry or un-revoke a session",
    (!sessionTamper.ok || sessionTamper.value === 0) &&
      tamperedSessionRow?.revoked_at !== null,
    { sessionTamper, tamperedSessionRow }
  )

  const promoteAttempt = await attempt(() =>
    db.user(alice.id, undefined, async (client) => {
      const result = await client.query(
        "update public.auth_users set is_platform_admin = true where id = $1",
        [alice.id]
      )
      return result.rowCount
    })
  )
  const afterPromote = await db.scalar<boolean>(
    "select is_platform_admin from public.auth_users where id = $1",
    [alice.id]
  )
  check(
    "a user actor cannot set is_platform_admin on their own account",
    (!promoteAttempt.ok || promoteAttempt.value === 0) &&
      afterPromote === false,
    { promoteAttempt, afterPromote }
  )

  // -------------------------------------------------------------------------
  // Password reset: single-use, expiry, purpose separation, session revocation
  // -------------------------------------------------------------------------

  const resetClock = new Date("2026-12-26T10:00:00.000Z")
  const nowReset = () => new Date(resetClock.getTime())
  const resetEmail = "auth-hardening-reset@example.com"

  const registered = await withAuthService(
    db,
    nowReset,
    {},
    (service) =>
      service.register({
        email: resetEmail,
        password: PASSWORD,
        fullName: "Reset Tester",
      })
  )
  const resetUser = await db.service((client) =>
    createPgAuthStore(asQueryClient(client)).findUserByEmail(resetEmail)
  )

  if (!registered.ok || !resetUser) {
    throw new Error("could not register the password reset fixture")
  }

  const verifyTokenRow = await db.one<{
    purpose: string
    token_hash: string
  }>(
    `select purpose, token_hash from public.auth_tokens
     where user_id = $1 and purpose = 'email_verify'`,
    [resetUser.id]
  )
  check(
    "registration stores only the hash of the email verification token",
    verifyTokenRow?.purpose === "email_verify" &&
      verifyTokenRow.token_hash ===
        hashToken(registered.emailVerificationToken ?? "") &&
      verifyTokenRow.token_hash !== registered.emailVerificationToken,
    verifyTokenRow
  )

  const preResetLogin = await withAuthService(db, nowReset, {}, (service) =>
    service.login({ email: resetEmail, password: PASSWORD, ip: "203.0.113.60" })
  )
  const resetRequested = await withAuthService(db, nowReset, {}, (service) =>
    service.requestPasswordReset({ email: resetEmail })
  )

  if (!resetRequested.ok || !resetRequested.resetToken) {
    throw new Error("could not request a password reset token")
  }

  const resetToken = resetRequested.resetToken
  const resetTokenRow = await db.one<{
    purpose: string
    token_hash: string
  }>(
    `select purpose, token_hash from public.auth_tokens
     where user_id = $1 and purpose = 'password_reset'`,
    [resetUser.id]
  )
  check(
    "a reset token is stored hashed under the password_reset purpose",
    resetTokenRow?.purpose === "password_reset" &&
      resetTokenRow.token_hash === hashToken(resetToken) &&
      resetTokenRow.token_hash !== resetToken &&
      !resetTokenRow.token_hash.includes(resetToken),
    resetTokenRow
  )

  const emailTokenAsReset = await withAuthService(
    db,
    nowReset,
    {},
    (service) =>
      service.resetPassword({
        token: registered.emailVerificationToken ?? "",
        password: NEW_PASSWORD,
      })
  )
  const tamperedReset = await withAuthService(
    db,
    nowReset,
    {},
    (service) =>
      service.resetPassword({
        token: tamperToken(resetToken),
        password: NEW_PASSWORD,
      })
  )
  check(
    "a reset token is bound to its purpose and must match its stored hash",
    !emailTokenAsReset.ok &&
      emailTokenAsReset.code === "invalid_token" &&
      !tamperedReset.ok &&
      tamperedReset.code === "invalid_token",
    { emailTokenAsReset, tamperedReset }
  )

  const bobReadsResetTokens = await db.user(
    bob.id,
    undefined,
    async (client) => {
      const result = await client.query(
        "select id from public.auth_tokens where user_id = $1",
        [resetUser.id]
      )
      return result.rows
    }
  )
  const tokenUpdateAttempt = await attempt(() =>
    db.user(resetUser.id, undefined, async (client) => {
      const result = await client.query(
        "update public.auth_tokens set used_at = now() where user_id = $1",
        [resetUser.id]
      )
      return result.rowCount
    })
  )
  const usedTokens = await db.scalar<number>(
    `select count(*)::int from public.auth_tokens
     where user_id = $1 and used_at is not null`,
    [resetUser.id]
  )
  check(
    "RLS hides another user's tokens and blocks a user from consuming them",
    bobReadsResetTokens.length === 0 &&
      (!tokenUpdateAttempt.ok || tokenUpdateAttempt.value === 0) &&
      usedTokens === 0,
    { bobReadsResetTokens, tokenUpdateAttempt, usedTokens }
  )

  const reset = await withAuthService(db, nowReset, {}, (service) =>
    service.resetPassword({ token: resetToken, password: NEW_PASSWORD })
  )
  const sessionAfterReset = await validate(
    preResetLogin.ok ? preResetLogin.token : "",
    new Date(resetClock.getTime() + 1_000)
  )
  const oldPasswordLogin = await withAuthService(db, nowReset, {}, (service) =>
    service.login({ email: resetEmail, password: PASSWORD, ip: "203.0.113.61" })
  )
  const newPasswordLogin = await withAuthService(db, nowReset, {}, (service) =>
    service.login({
      email: resetEmail,
      password: NEW_PASSWORD,
      ip: "203.0.113.62",
    })
  )
  check(
    "a successful reset changes the password and revokes pre-reset sessions",
    reset.ok &&
      !sessionAfterReset.ok &&
      sessionAfterReset.reason === "revoked" &&
      !oldPasswordLogin.ok &&
      newPasswordLogin.ok,
    { reset, sessionAfterReset, oldPasswordLogin, newPasswordLogin }
  )

  const replayedReset = await withAuthService(db, nowReset, {}, (service) =>
    service.resetPassword({ token: resetToken, password: "another long passphrase" })
  )
  check(
    "a reset token cannot be reused after it is consumed",
    !replayedReset.ok && replayedReset.code === "invalid_token",
    replayedReset
  )

  const expiryClock = new Date("2026-12-27T10:00:00.000Z")
  const nowExpiry = () => new Date(expiryClock.getTime())
  const expiryEmail = "auth-hardening-reset-expiry@example.com"
  await withAuthService(
    db,
    nowExpiry,
    { passwordResetTtlMs: 1_000 },
    (service) =>
      service.register({
        email: expiryEmail,
        password: PASSWORD,
        fullName: "Expiry Tester",
      })
  )
  const expiryRequest = await withAuthService(
    db,
    nowExpiry,
    { passwordResetTtlMs: 1_000 },
    (service) => service.requestPasswordReset({ email: expiryEmail })
  )
  expiryClock.setTime(expiryClock.getTime() + 2_000)
  const expiredReset = await withAuthService(
    db,
    nowExpiry,
    { passwordResetTtlMs: 1_000 },
    (service) =>
      service.resetPassword({
        token: expiryRequest.ok ? expiryRequest.resetToken ?? "" : "",
        password: NEW_PASSWORD,
      })
  )
  check(
    "an expired reset token is refused",
    !expiredReset.ok && expiredReset.code === "invalid_token",
    expiredReset
  )

  // -------------------------------------------------------------------------
  // Recovery codes: single-use at the database, normalised input, user scoped
  // -------------------------------------------------------------------------

  const recoveryUser = await createUser(
    db,
    "auth-hardening-recovery@example.com"
  )
  const recoveryOther = await createUser(
    db,
    "auth-hardening-recovery-other@example.com"
  )
  const recoveryCodes = generateRecoveryCodes(3)
  const recoveryHashes = recoveryCodes.map(hashRecoveryCode)

  await db.service(async (client) => {
    for (const codeHash of recoveryHashes) {
      await client.query(
        `insert into public.auth_recovery_codes (user_id, code_hash)
         values ($1, $2)`,
        [recoveryUser.id, codeHash]
      )
    }
  })

  const storedRecoveryRows = await db.service(async (client) => {
    const result = await client.query(
      `select code_hash, used_at from public.auth_recovery_codes
       where user_id = $1`,
      [recoveryUser.id]
    )
    return result.rows as Array<{
      code_hash: string
      used_at: Date | string | null
    }>
  })
  check(
    "recovery codes are stored as hashes, never plaintext, and start unused",
    storedRecoveryRows.length === 3 &&
      storedRecoveryRows.every((row) => row.used_at === null) &&
      storedRecoveryRows.every(
        (row) =>
          !recoveryCodes.includes(row.code_hash) &&
          recoveryCodes.every((code) => !row.code_hash.includes(code))
      ),
    storedRecoveryRows
  )

  const duplicateRecovery = await expectCode(
    () =>
      db.service(async (client) => {
        await client.query(
          `insert into public.auth_recovery_codes (user_id, code_hash)
           values ($1, $2)`,
          [recoveryUser.id, recoveryHashes[0]]
        )
      }),
    "23505"
  )
  check(
    "a duplicate recovery code hash for one user is rejected",
    duplicateRecovery.ok,
    duplicateRecovery.error
  )

  const otherReadsRecovery = await db.user(
    recoveryOther.id,
    undefined,
    async (client) => {
      const result = await client.query(
        "select id from public.auth_recovery_codes where user_id = $1",
        [recoveryUser.id]
      )
      return result.rows
    }
  )
  const recoveryUpdateAttempt = await attempt(() =>
    db.user(recoveryUser.id, undefined, async (client) => {
      const result = await client.query(
        "update public.auth_recovery_codes set used_at = now() where user_id = $1",
        [recoveryUser.id]
      )
      return result.rowCount
    })
  )
  const recoveryUsedAfterTamper = await db.scalar<number>(
    `select count(*)::int from public.auth_recovery_codes
     where user_id = $1 and used_at is not null`,
    [recoveryUser.id]
  )
  check(
    "RLS scopes recovery codes to their owner and blocks direct consumption",
    otherReadsRecovery.length === 0 &&
      (!recoveryUpdateAttempt.ok || recoveryUpdateAttempt.value === 0) &&
      recoveryUsedAfterTamper === 0,
    { otherReadsRecovery, recoveryUpdateAttempt, recoveryUsedAfterTamper }
  )

  const recoveryOutcome = await db.service(async (client) => {
    const store = sqlRecoveryStore(client)
    const recoveryAt = new Date("2026-12-28T10:00:00.000Z")
    const first = await consumeRecoveryCode(
      ` ${recoveryCodes[0].toLowerCase().replace(/-/g, " ")} `,
      recoveryUser.id,
      store,
      recoveryAt
    )
    const reuse = await consumeRecoveryCode(
      recoveryCodes[0],
      recoveryUser.id,
      store,
      recoveryAt
    )
    const second = await consumeRecoveryCode(
      recoveryCodes[1],
      recoveryUser.id,
      store,
      recoveryAt
    )
    const unknown = await consumeRecoveryCode(
      generateRecoveryCodes(1)[0] ?? "AAAA-BBBB-CCCC-DDDD",
      recoveryUser.id,
      store,
      recoveryAt
    )
    const otherUserCode = await consumeRecoveryCode(
      recoveryCodes[2],
      recoveryOther.id,
      store,
      recoveryAt
    )
    const rows = await store.listRecoveryCodes(recoveryUser.id)
    return { first, reuse, second, unknown, otherUserCode, rows }
  })
  check(
    "a recovery code is single-use, normalised, and cannot redeem another user's code",
    recoveryOutcome.first &&
      !recoveryOutcome.reuse &&
      recoveryOutcome.second &&
      !recoveryOutcome.unknown &&
      !recoveryOutcome.otherUserCode &&
      recoveryOutcome.rows.filter((row) => row.usedAt !== null).length === 2,
    recoveryOutcome
  )

  // -------------------------------------------------------------------------
  // Login rate limiting: lockout, successful clear, IP scope and RLS
  // -------------------------------------------------------------------------

  const rateClock = new Date("2026-12-29T10:00:00.000Z")
  const nowRate = () => new Date(rateClock.getTime())
  const rateUser = await createUser(db, "auth-hardening-rate@example.com")
  const otherRateUser = await createUser(
    db,
    "auth-hardening-rate-other@example.com"
  )
  const ratePolicy = {
    windowMs: 60_000,
    emailFailureLimit: 2,
    ipFailureLimit: 3,
    baseLockoutMs: 1_000,
    maxLockoutMs: 8_000,
  }
  const rateLogin = (email: string, password: string, ip: string) =>
    withAuthService(db, nowRate, { rateLimitPolicy: ratePolicy }, (service) =>
      service.login({ email, password, ip })
    )

  const firstFailure = await rateLogin(
    rateUser.email,
    "wrong password one",
    "203.0.113.70"
  )
  const secondFailure = await rateLogin(
    rateUser.email,
    "wrong password two",
    "203.0.113.70"
  )
  const lockedCorrectPassword = await rateLogin(
    rateUser.email,
    PASSWORD,
    "203.0.113.70"
  )
  const sessionsWhileLocked = await db.scalar<number>(
    "select count(*)::int from public.auth_sessions where user_id = $1",
    [rateUser.id]
  )
  const lockedAttempts = await db.scalar<number>(
    `select count(*)::int from public.auth_login_attempts
     where email_lower = $1 and success = false`,
    [rateUser.email]
  )
  check(
    "the email failure limit locks out even the correct password and records the failures",
    !firstFailure.ok &&
      !secondFailure.ok &&
      firstFailure.code === "invalid_credentials" &&
      secondFailure.code === "invalid_credentials" &&
      !lockedCorrectPassword.ok &&
      lockedCorrectPassword.code === "rate_limited" &&
      (lockedCorrectPassword.retryAfterSeconds ?? 0) >= 1 &&
      sessionsWhileLocked === 0 &&
      lockedAttempts === 2,
    {
      firstFailure,
      secondFailure,
      lockedCorrectPassword,
      sessionsWhileLocked,
      lockedAttempts,
    }
  )

  rateClock.setTime(rateClock.getTime() + 1_000)
  const afterLockout = await rateLogin(
    rateUser.email,
    PASSWORD,
    "203.0.113.70"
  )
  check(
    "the email lockout expires after the base window and a correct login succeeds",
    afterLockout.ok && afterLockout.session.pendingTotp === false,
    afterLockout
  )

  for (const [email, password] of [
    [rateUser.email, "wrong password"],
    [otherRateUser.email, "wrong password"],
    ["auth-hardening-rate-unknown@example.com", "wrong password"],
  ] as const) {
    await rateLogin(email, password, "198.51.100.77")
  }
  const ipBlocked = await rateLogin(
    rateUser.email,
    PASSWORD,
    "198.51.100.77"
  )
  check(
    "failures across several emails lock out the source IP scope",
    !ipBlocked.ok &&
      ipBlocked.code === "rate_limited" &&
      (ipBlocked.retryAfterSeconds ?? 0) >= 1,
    ipBlocked
  )

  const attemptsVisibleToUser = await db.user(
    rateUser.id,
    undefined,
    async (client) => {
      const result = await client.query(
        "select id from public.auth_login_attempts"
      )
      return result.rows.length
    }
  )
  const attemptInsertAsUser = await attempt(() =>
    db.user(rateUser.id, undefined, async (client) => {
      await client.query(
        `insert into public.auth_login_attempts (email_lower, ip, success)
         values ('forged@example.com', '203.0.113.99', true)`
      )
    })
  )
  check(
    "login attempt records are service-only under RLS",
    attemptsVisibleToUser === 0 && !attemptInsertAsUser.ok,
    { attemptsVisibleToUser, attemptInsertAsUser }
  )

  finish("auth-hardening")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
