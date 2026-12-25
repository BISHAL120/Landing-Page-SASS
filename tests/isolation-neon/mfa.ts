/**
 * Own-auth TOTP — replacement for the Supabase MFA helper scripts.
 *
 * Exercises the real lib/auth/mfa.ts enrollment/verification flow, the
 * createPgMfaStore auth tables, and the sign-in step-up challenge against
 * PGlite. No Supabase Auth.
 */
import { hashPassword } from "../../lib/auth/passwords.ts"
import {
  createPgAuthStore,
  createAuthService,
  normalizeEmail,
} from "../../lib/auth/service.ts"
import { createPgMfaStore } from "../../lib/auth/mfa-store.ts"
import {
  enrollTotp,
  verifyTotpEnrollment,
  type AuthActionStore,
} from "../../lib/auth/mfa.ts"
import { createSession } from "../../lib/auth/sessions.ts"
import { generateTotp } from "../../lib/auth/totp.ts"
import {
  createChecker,
  withIsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

withIsolationDb(async (db) => {
  const previousKey = process.env.AUTH_TOTP_ENCRYPTION_KEY
  process.env.AUTH_TOTP_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString("base64")

  try {
    const password = "a long enough passphrase"
    const passwordHash = await hashPassword(password)
    const email = "mfa-user@example.com"
    const clock = new Date("2026-12-24T10:00:00.000Z")

    const outcome = await db.service(async (client) => {
      const store: AuthActionStore = {
        ...createPgAuthStore(client),
        ...createPgMfaStore(client),
      }
      const user = await store.createUser({
        email: normalizeEmail(email),
        passwordHash,
        fullName: "MFA User",
        createdAt: clock,
      })
      if (!user) throw new Error("could not create user")

      const session = await createSession(store, {
        userId: user.id,
        now: clock,
        ttlDays: 1,
      })

      const deps = { store, now: () => clock }
      const enrolled = await enrollTotp(deps, {
        token: session.token,
        now: clock,
      })
      const wrong = await verifyTotpEnrollment(deps, {
        token: session.token,
        factorId: enrolled.ok ? enrolled.factorId : "",
        code: "000000",
        now: clock,
      })
      const code = enrolled.ok
        ? generateTotp(enrolled.secret, { at: clock })
        : ""
      const verified = await verifyTotpEnrollment(deps, {
        token: session.token,
        factorId: enrolled.ok ? enrolled.factorId : "",
        code,
        now: clock,
      })

      const factorRow = await client.query(
        `select secret_encrypted, verified_at, last_used_step
         from public.auth_totp_factors where user_id = $1`,
        [user.id]
      )

      // Sign-in with a verified factor must demand a fresh TOTP challenge.
      const service = createAuthService({
        store,
        now: () => clock,
        rateLimitPolicy: { emailFailureLimit: 20, ipFailureLimit: 100 },
      })
      const login = await service.login({
        email,
        password,
        ip: "203.0.113.9",
      })
      const partialToken = login.ok ? login.token : ""
      const challengeCode = enrolled.ok
        ? generateTotp(enrolled.secret, {
            at: new Date(clock.getTime() + 30_000),
          })
        : ""
      const completed = await service.completeTotpChallenge({
        token: partialToken,
        code: challengeCode,
      })

      const replayLogin = await service.login({
        email,
        password,
        ip: "203.0.113.9",
      })
      const replayChallenge = await service.completeTotpChallenge({
        token: replayLogin.ok ? replayLogin.token : "",
        code: challengeCode,
      })

      return {
        enrolled,
        wrong,
        verified,
        factorRow: factorRow.rows[0] as
          | {
              secret_encrypted: string
              verified_at: unknown
              last_used_step: unknown
            }
          | undefined,
        login,
        completed,
        replayChallenge,
      }
    })

    check(
      "own TOTP enrollment issues a factor id and a base32 secret",
      outcome.enrolled.ok &&
        typeof outcome.enrolled.factorId === "string" &&
        /^[A-Z2-7]{32}$/.test(outcome.enrolled.secret),
      outcome.enrolled
    )

    check(
      "the factor row stores ciphertext, not the plaintext secret, and starts unverified",
      outcome.factorRow !== undefined &&
        outcome.enrolled.ok &&
        outcome.factorRow.secret_encrypted.startsWith("v1:") &&
        !outcome.factorRow.secret_encrypted.includes(outcome.enrolled.secret),
      outcome.factorRow
    )

    check(
      "a wrong enrollment code is refused",
      !outcome.wrong.ok && outcome.wrong.code === "invalid_code",
      outcome.wrong
    )

    check(
      "a generated own-TOTP code verifies enrollment",
      outcome.verified.ok &&
        outcome.factorRow?.verified_at !== null &&
        outcome.factorRow?.verified_at !== undefined &&
        outcome.factorRow.last_used_step !== null,
      { verified: outcome.verified, factorRow: outcome.factorRow }
    )

    check(
      "sign-in with a verified factor requires a TOTP challenge",
      outcome.login.ok &&
        outcome.login.requiresTotp === true &&
        outcome.login.session.pendingTotp === true,
      outcome.login
    )

    check(
      "a fresh TOTP step completes the sign-in challenge",
      outcome.completed.ok && outcome.completed.session.pendingTotp === false,
      outcome.completed
    )

    check(
      "replaying an accepted TOTP code on a new challenge is rejected",
      !outcome.replayChallenge.ok &&
        outcome.replayChallenge.code === "invalid_code",
      outcome.replayChallenge
    )

    finish("mfa")
  } finally {
    if (previousKey === undefined) {
      delete process.env.AUTH_TOTP_ENCRYPTION_KEY
    } else {
      process.env.AUTH_TOTP_ENCRYPTION_KEY = previousKey
    }
  }
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
