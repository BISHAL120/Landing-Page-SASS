import { query, queryOne, type QueryClient } from "../db/query"
import { SESSION_COOKIE_NAME } from "./cookies"
import { generateToken, hashToken } from "./tokens"

export { SESSION_COOKIE_NAME }

/**
 * Database-backed sessions.
 *
 * The browser holds an opaque random token in an httpOnly cookie; the database
 * stores only its sha256 hash. Validation checks expiry and revocation on every
 * request and slides last_seen_at with a throttle so a busy client does not
 * write on every call. Rotation issues a new token and revokes the old one,
 * which is what a privilege change (completing 2FA, password change) requires.
 */

const DEFAULT_SESSION_TTL_DAYS = 7
const MAX_SESSION_TTL_DAYS = 365
const DAY_MS = 24 * 60 * 60 * 1000
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000

export type SessionRecord = {
  id: string
  userId: string
  tokenHash: string
  createdAt: Date
  expiresAt: Date
  lastSeenAt: Date
  revokedAt: Date | null
  pendingTotp: boolean
  userAgent: string | null
  ip: string | null
}

export type CreateSessionRecordInput = {
  userId: string
  tokenHash: string
  createdAt: Date
  expiresAt: Date
  lastSeenAt: Date
  pendingTotp: boolean
  userAgent: string | null
  ip: string | null
}

export interface SessionStore {
  insertSession(input: CreateSessionRecordInput): Promise<SessionRecord>
  findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>
  findSessionById(id: string): Promise<SessionRecord | null>
  updateSessionLastSeen(sessionId: string, lastSeenAt: Date): Promise<void>
  revokeSessionById(sessionId: string, revokedAt: Date): Promise<boolean>
  revokeSessionByTokenHash(
    tokenHash: string,
    revokedAt: Date
  ): Promise<boolean>
  revokeAllSessionsForUser(
    userId: string,
    revokedAt: Date,
    exceptSessionId?: string
  ): Promise<number>
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * Session lifetime in days, from AUTH_SESSION_TTL_DAYS. A malformed value is a
 * configuration fault, so it throws rather than silently using a default that
 * could be much longer than intended.
 */
export function sessionTtlDays(): number {
  const raw = process.env.AUTH_SESSION_TTL_DAYS?.trim()

  if (!raw) {
    return DEFAULT_SESSION_TTL_DAYS
  }

  const days = Number(raw)

  if (
    !Number.isInteger(days) ||
    days < 1 ||
    days > MAX_SESSION_TTL_DAYS
  ) {
    throw new Error(
      `AUTH_SESSION_TTL_DAYS must be an integer from 1 to ${MAX_SESSION_TTL_DAYS}.`
    )
  }

  return days
}

export function sessionTtlMs(days: number = sessionTtlDays()): number {
  return days * DAY_MS
}

// ---------------------------------------------------------------------------
// Cookie helpers (pure, unit-testable without the Next.js runtime)
// ---------------------------------------------------------------------------

export type SessionCookieOptions = {
  name: string
  httpOnly: true
  secure: boolean
  sameSite: "lax"
  path: "/"
  maxAge: number
}

export function sessionCookieOptions(input: {
  maxAgeSeconds: number
  secure?: boolean
}): SessionCookieOptions {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    secure: input.secure ?? process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: Math.max(0, Math.floor(input.maxAgeSeconds)),
  }
}

/** Seconds until a session expires, never negative. */
export function sessionMaxAgeSeconds(
  expiresAt: Date,
  now: Date = new Date()
): number {
  return Math.max(
    0,
    Math.floor((expiresAt.getTime() - now.getTime()) / 1000)
  )
}

/**
 * Serialises a Set-Cookie value for a session token. Max-Age is derived from
 * the server-side expiry, so the cookie cannot outlive the database row.
 */
export function serializeSessionCookie(
  token: string,
  input: { maxAgeSeconds: number; secure?: boolean }
): string {
  const options = sessionCookieOptions(input)
  const parts = [
    `${options.name}=${encodeURIComponent(token)}`,
    `Path=${options.path}`,
    `Max-Age=${options.maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
  ]

  if (options.secure) {
    parts.push("Secure")
  }

  return parts.join("; ")
}

export function sessionCookieForSession(
  token: string,
  session: Pick<SessionRecord, "expiresAt">,
  options: { secure?: boolean; now?: Date } = {}
): string {
  return serializeSessionCookie(token, {
    maxAgeSeconds: sessionMaxAgeSeconds(
      session.expiresAt,
      options.now ?? new Date()
    ),
    secure: options.secure,
  })
}

export function clearSessionCookie(secure?: boolean): string {
  return serializeSessionCookie("", { maxAgeSeconds: 0, secure })
}

// ---------------------------------------------------------------------------
// Session lifecycle
// ---------------------------------------------------------------------------

export type CreateSessionOptions = {
  userId: string
  ttlDays?: number
  now?: Date
  pendingTotp?: boolean
  userAgent?: string | null
  ip?: string | null
}

export type CreatedSession = {
  token: string
  session: SessionRecord
}

export async function createSession(
  store: SessionStore,
  options: CreateSessionOptions
): Promise<CreatedSession> {
  const now = options.now ?? new Date()
  const ttlDays = options.ttlDays ?? sessionTtlDays()
  const expiresAt = new Date(now.getTime() + sessionTtlMs(ttlDays))
  const token = generateToken()

  const session = await store.insertSession({
    userId: options.userId,
    tokenHash: hashToken(token),
    createdAt: now,
    expiresAt,
    lastSeenAt: now,
    pendingTotp: options.pendingTotp ?? false,
    userAgent: options.userAgent ?? null,
    ip: options.ip ?? null,
  })

  return { token, session }
}

export type ValidateSessionOptions = {
  now?: Date
  requireFull?: boolean
  touchThrottleMs?: number
}

export type ValidateSessionResult =
  | { ok: true; session: SessionRecord }
  | {
      ok: false
      reason: "missing" | "expired" | "revoked" | "pending_totp"
    }

/**
 * Validates a session token. Pass `requireFull: true` (or use
 * `validateFullSession`) before treating the caller as authenticated for API or
 * data access: a partial session from a password step that still owes a TOTP
 * challenge must not pass that gate.
 */
export async function validateSession(
  store: SessionStore,
  token: string,
  options: ValidateSessionOptions = {}
): Promise<ValidateSessionResult> {
  if (!token) {
    return { ok: false, reason: "missing" }
  }

  const now = options.now ?? new Date()
  const session = await store.findSessionByTokenHash(hashToken(token))

  if (!session) {
    return { ok: false, reason: "missing" }
  }

  if (session.revokedAt !== null) {
    return { ok: false, reason: "revoked" }
  }

  if (session.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: "expired" }
  }

  if (options.requireFull && session.pendingTotp) {
    return { ok: false, reason: "pending_totp" }
  }

  const throttle = options.touchThrottleMs ?? LAST_SEEN_THROTTLE_MS

  if (now.getTime() - session.lastSeenAt.getTime() >= throttle) {
    await store.updateSessionLastSeen(session.id, now)
    session.lastSeenAt = now
  }

  return { ok: true, session }
}

/** Validates a fully authenticated session; partial TOTP sessions are refused. */
export async function validateFullSession(
  store: SessionStore,
  token: string,
  options: Omit<ValidateSessionOptions, "requireFull"> = {}
): Promise<ValidateSessionResult> {
  return validateSession(store, token, { ...options, requireFull: true })
}

export type RotateSessionOptions = {
  now?: Date
  ttlDays?: number
  pendingTotp?: boolean
  userAgent?: string | null
  ip?: string | null
}

export type RotateSessionResult =
  | { ok: true; token: string; session: SessionRecord }
  | { ok: false; reason: "missing" | "expired" | "revoked" }

/**
 * Issues a fresh token and revokes the previous session. Called on privilege
 * changes so a token captured before the change cannot be reused afterwards.
 */
export async function rotateSession(
  store: SessionStore,
  token: string,
  options: RotateSessionOptions = {}
): Promise<RotateSessionResult> {
  if (!token) {
    return { ok: false, reason: "missing" }
  }

  const now = options.now ?? new Date()
  const existing = await store.findSessionByTokenHash(hashToken(token))

  if (!existing) {
    return { ok: false, reason: "missing" }
  }

  if (existing.revokedAt !== null) {
    return { ok: false, reason: "revoked" }
  }

  if (existing.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: "expired" }
  }

  const revoked = await store.revokeSessionById(existing.id, now)

  if (!revoked) {
    return { ok: false, reason: "revoked" }
  }

  const created = await createSession(store, {
    userId: existing.userId,
    ttlDays: options.ttlDays,
    now,
    pendingTotp: options.pendingTotp ?? existing.pendingTotp,
    userAgent:
      options.userAgent !== undefined ? options.userAgent : existing.userAgent,
    ip: options.ip !== undefined ? options.ip : existing.ip,
  })

  return { ok: true, token: created.token, session: created.session }
}

export async function revokeSession(
  store: SessionStore,
  token: string,
  now: Date = new Date()
): Promise<boolean> {
  if (!token) {
    return false
  }

  return store.revokeSessionByTokenHash(hashToken(token), now)
}

export async function revokeAllSessions(
  store: SessionStore,
  userId: string,
  options: { now?: Date; exceptSessionId?: string } = {}
): Promise<number> {
  return store.revokeAllSessionsForUser(
    userId,
    options.now ?? new Date(),
    options.exceptSessionId
  )
}

// ---------------------------------------------------------------------------
// Postgres session store
// ---------------------------------------------------------------------------

type SessionRow = {
  id: string
  user_id: string
  token_hash: string
  created_at: Date | string
  expires_at: Date | string
  last_seen_at: Date | string
  revoked_at: Date | string | null
  pending_totp: boolean
  user_agent: string | null
  ip: string | null
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

function mapSessionRow(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    createdAt: toDate(row.created_at),
    expiresAt: toDate(row.expires_at),
    lastSeenAt: toDate(row.last_seen_at),
    revokedAt: row.revoked_at === null ? null : toDate(row.revoked_at),
    pendingTotp: row.pending_totp,
    userAgent: row.user_agent,
    ip: row.ip,
  }
}

const SESSION_COLUMNS = `
  id, user_id, token_hash, created_at, expires_at, last_seen_at,
  revoked_at, pending_totp, user_agent, ip
`

/**
 * A SessionStore over a pg QueryClient. Callers should run auth operations
 * inside `withServiceTransaction` so RLS sees app.actor = 'service'.
 */
export function createPgSessionStore(client: QueryClient): SessionStore {
  return {
    async insertSession(input) {
      const row = await queryOne<SessionRow>(
        client,
        `insert into public.auth_sessions (
           user_id, token_hash, created_at, expires_at, last_seen_at,
           pending_totp, user_agent, ip
         )
         values ($1, $2, $3, $4, $5, $6, $7, $8::inet)
         returning ${SESSION_COLUMNS}`,
        [
          input.userId,
          input.tokenHash,
          input.createdAt,
          input.expiresAt,
          input.lastSeenAt,
          input.pendingTotp,
          input.userAgent,
          input.ip,
        ]
      )

      if (!row) {
        throw new Error("Session insert returned no row.")
      }

      return mapSessionRow(row)
    },

    async findSessionByTokenHash(tokenHash) {
      const row = await queryOne<SessionRow>(
        client,
        `select ${SESSION_COLUMNS}
         from public.auth_sessions
         where token_hash = $1`,
        [tokenHash]
      )

      return row ? mapSessionRow(row) : null
    },

    async findSessionById(id) {
      const row = await queryOne<SessionRow>(
        client,
        `select ${SESSION_COLUMNS}
         from public.auth_sessions
         where id = $1`,
        [id]
      )

      return row ? mapSessionRow(row) : null
    },

    async updateSessionLastSeen(sessionId, lastSeenAt) {
      await query(
        client,
        `update public.auth_sessions
         set last_seen_at = $2
         where id = $1`,
        [sessionId, lastSeenAt]
      )
    },

    async revokeSessionById(sessionId, revokedAt) {
      const rows = await query<{ id: string }>(
        client,
        `update public.auth_sessions
         set revoked_at = $2
         where id = $1 and revoked_at is null
         returning id`,
        [sessionId, revokedAt]
      )

      return rows.length > 0
    },

    async revokeSessionByTokenHash(tokenHash, revokedAt) {
      const rows = await query<{ id: string }>(
        client,
        `update public.auth_sessions
         set revoked_at = $2
         where token_hash = $1 and revoked_at is null
         returning id`,
        [tokenHash, revokedAt]
      )

      return rows.length > 0
    },

    async revokeAllSessionsForUser(userId, revokedAt, exceptSessionId) {
      const rows = exceptSessionId
        ? await query<{ id: string }>(
            client,
            `update public.auth_sessions
             set revoked_at = $2
             where user_id = $1 and revoked_at is null and id <> $3
             returning id`,
            [userId, revokedAt, exceptSessionId]
          )
        : await query<{ id: string }>(
            client,
            `update public.auth_sessions
             set revoked_at = $2
             where user_id = $1 and revoked_at is null
             returning id`,
            [userId, revokedAt]
          )

      return rows.length
    },
  }
}
