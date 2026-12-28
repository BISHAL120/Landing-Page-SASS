import { cache } from "react"
import { cookies } from "next/headers"
import { redirect } from "next/navigation"

import { query, queryOne } from "@/lib/db/query"
import { withServiceTransaction } from "@/lib/db/tenant"
import { isSafeRelativePath } from "@/lib/auth/redirect"
import { createPgAuthStore } from "@/lib/auth/service"
import { validateSession, type SessionRecord } from "@/lib/auth/sessions"
import {
  SESSION_COOKIE_NAME,
  isSessionTokenFormatValid,
} from "@/lib/auth/cookies"
import {
  buildMfaState,
  evaluateMfaStepUp,
  evaluateSuspendedRead,
  hasVerifiedFactor,
  resolveSessionUser,
  sessionHasFullAssurance,
  type ApiUserResult,
  type MfaFactorRow,
  type MfaState,
  type SessionResolution,
  type SessionUser,
} from "@/lib/auth/session-core"

export type {
  ApiUserResult,
  MfaFactor,
  MfaState,
  SessionUser,
} from "@/lib/auth/session-core"

/**
 * Session and authorization reads for the own-auth core.
 *
 * The browser carries only an opaque token; validity lives in the Neon
 * control-plane auth_sessions table and is checked here on every auth
 * decision. `getCurrentUser` only returns a user for a fully authenticated
 * session - a password step that still owes a second factor is never a user.
 */

type FactorDbRow = {
  id: string
  user_id: string
  verified_at: Date | string | null
  created_at: Date | string
}

type SessionContext = {
  hasSession: boolean
  session: SessionRecord | null
  factors: MfaFactorRow[]
  fullAssurance: boolean
  user: SessionUser | null
  userId: string | null
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

function mapFactorRow(row: FactorDbRow): MfaFactorRow {
  return {
    id: row.id,
    userId: row.user_id,
    verifiedAt: row.verified_at === null ? null : toDate(row.verified_at),
    createdAt: toDate(row.created_at),
  }
}

function logSessionFailure(operation: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "unknown error"
  console.error(`[auth] ${operation} failed:`, message)
}

async function readSessionToken(): Promise<string | null> {
  const cookieStore = await cookies()
  const value = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null

  return isSessionTokenFormatValid(value) ? value : null
}

const loadSessionContext = cache(
  async (token: string): Promise<SessionContext> => {
    return withServiceTransaction(async (client) => {
      const store = createPgAuthStore(client)
      const now = new Date()
      const validated = await validateSession(store, token, { now })

      if (!validated.ok) {
        return {
          hasSession: false,
          session: null,
          factors: [],
          fullAssurance: false,
          user: null,
          userId: null,
        }
      }

      const session = validated.session
      const rows = await query<FactorDbRow>(
        client,
        `select id, user_id, verified_at, created_at
         from public.auth_totp_factors
         where user_id = $1`,
        [session.userId]
      )
      const factors = rows.map(mapFactorRow)
      const fullAssurance = sessionHasFullAssurance(session, factors)
      let user: SessionUser | null = null

      if (fullAssurance) {
        const found = await store.findUserById(session.userId)
        user = found ? { id: found.id, email: found.email } : null
      }

      return {
        hasSession: true,
        session,
        factors,
        fullAssurance,
        user,
        userId: session.userId,
      }
    })
  }
)

export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const token = await readSessionToken()

  if (!token) {
    return null
  }

  try {
    const context = await loadSessionContext(token)
    return context.session && context.fullAssurance ? context.user : null
  } catch (error) {
    // Fail closed: a session that cannot be verified is not a session.
    logSessionFailure("session read", error)
    return null
  }
})

/**
 * True when this session must complete a second factor before it is fully
 * authenticated. A factors read failure when a session exists fails closed.
 */
export const isMfaStepUpRequired = cache(async (): Promise<boolean> => {
  const token = await readSessionToken()

  if (!token) {
    return false
  }

  try {
    const context = await loadSessionContext(token)

    if (!context.session) {
      return false
    }

    return evaluateMfaStepUp({
      hasSession: true,
      hasVerifiedFactor: hasVerifiedFactor(context.factors),
      fullAssurance: context.fullAssurance,
    })
  } catch (error) {
    logSessionFailure("MFA state read", error)
    return true
  }
})

function emptyMfaState(): MfaState {
  return {
    currentLevel: null,
    nextLevel: null,
    hasVerifiedFactor: false,
    factors: [],
  }
}

/**
 * The account's second-factor state for this session: the factor list comes
 * from auth_totp_factors and the assurance level from the session's
 * pending_totp flag plus whether the session postdates the verified factor.
 */
export const getMfaState = cache(async (): Promise<MfaState> => {
  const token = await readSessionToken()

  if (!token) {
    return emptyMfaState()
  }

  try {
    const context = await loadSessionContext(token)
    return buildMfaState({
      session: context.session,
      factors: context.factors,
    })
  } catch (error) {
    logSessionFailure("MFA state read", error)
    return emptyMfaState()
  }
})

/**
 * True when an operator has suspended this account.
 *
 * Fails open on a transient read failure: the read is not evidence of a
 * suspension, and locking every merchant out of the product over a database
 * hiccup is the worse failure. Database predicates still deny them data until
 * the control-plane read recovers.
 */
export const isProfileSuspended = cache(
  async (userId: string): Promise<boolean> => {
    try {
      const row = await withServiceTransaction((client) =>
        queryOne<{ status: string | null }>(
          client,
          `select status from public.auth_users where id = $1`,
          [userId]
        )
      )

      return evaluateSuspendedRead({
        readFailed: false,
        status: row?.status,
      })
    } catch (error) {
      logSessionFailure("account status read", error)
      return evaluateSuspendedRead({ readFailed: true, status: null })
    }
  }
)

/**
 * Control-plane platform-admin flag. Separate from workspace roles; this only
 * answers the operator-surface question.
 */
export const isPlatformAdminUser = cache(
  async (userId: string): Promise<boolean> => {
    try {
      const row = await withServiceTransaction((client) =>
        queryOne<{ is_platform_admin: boolean }>(
          client,
          `select is_platform_admin from public.auth_users where id = $1`,
          [userId]
        )
      )

      return row?.is_platform_admin === true
    } catch (error) {
      logSessionFailure("platform admin read", error)
      return false
    }
  }
)

function loginRedirect(next?: string): never {
  redirect(
    next && isSafeRelativePath(next)
      ? `/login?next=${encodeURIComponent(next)}`
      : "/login"
  )
}

function twoFactorRedirect(next?: string): never {
  redirect(
    next && isSafeRelativePath(next)
      ? `/two-factor-authentication?next=${encodeURIComponent(next)}`
      : "/two-factor-authentication"
  )
}

/**
 * Requires a fully authenticated user, redirecting otherwise.
 *
 * Called from Server Components and Server Actions. Never rely on the proxy for
 * this - a matcher change can silently remove its coverage. A partial session
 * (still owing TOTP) is sent to the challenge, not treated as signed in.
 */
export async function requireUser(next?: string): Promise<SessionUser> {
  const token = await readSessionToken()

  if (!token) {
    loginRedirect(next)
  }

  let context: SessionContext

  try {
    context = await loadSessionContext(token)
  } catch (error) {
    logSessionFailure("session read", error)
    throw new Error("Could not verify your session. Please try again.")
  }

  if (!context.session || !context.userId) {
    loginRedirect(next)
  }

  // Checked before the MFA step-up: a suspended account must not be able to
  // complete a second factor into a session it cannot use anyway.
  if (await isProfileSuspended(context.userId)) {
    redirect("/account-suspended")
  }

  if (!context.fullAssurance || !context.user) {
    // A pending token whose verified factor no longer exists cannot be stepped
    // up; send the person to sign in again rather than to a dead-end challenge.
    if (!hasVerifiedFactor(context.factors)) {
      loginRedirect(next)
    }

    twoFactorRedirect(next)
  }

  return context.user
}

/**
 * The authenticated user for a route handler, or why there isn't one.
 *
 * Same checks as requireUser without redirects. A pending-MFA session is a
 * distinct refusal so an API caller is told to finish signing in rather than
 * being collapsed into "unauthenticated".
 */
export const requireApiUser = cache(async (): Promise<ApiUserResult> => {
  const token = await readSessionToken()

  if (!token) {
    return { ok: false, reason: "unauthenticated" }
  }

  let context: SessionContext | null = null

  try {
    context = await loadSessionContext(token)
  } catch (error) {
    logSessionFailure("session read", error)
    return { ok: false, reason: "unauthenticated" }
  }

  if (!context.session || !context.userId) {
    return { ok: false, reason: "unauthenticated" }
  }

  if (await isProfileSuspended(context.userId)) {
    return { ok: false, reason: "suspended" }
  }

  if (!context.fullAssurance || !context.user) {
    if (!hasVerifiedFactor(context.factors)) {
      return { ok: false, reason: "unauthenticated" }
    }

    return { ok: false, reason: "mfa_required" }
  }

  return { ok: true, user: context.user }
})

// Re-exported for tests that exercise the pure resolution directly.
export { resolveSessionUser }
export type { SessionResolution }
