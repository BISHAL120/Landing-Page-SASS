import { isIP } from "node:net"

import { hashInvitationToken } from "./invitation-token"
import { isSafeRelativePath } from "./redirect"
import {
  forgotPasswordSchema,
  resetPasswordSchema,
  signInSchema,
  signUpSchema,
  verifyCodeSchema,
  verifyEnrollmentSchema,
} from "./schema"
import {
  INVALID_CODE_MESSAGE,
  INVALID_CREDENTIALS_MESSAGE,
  INVALID_TOKEN_MESSAGE,
  MFA_REQUIRED_MESSAGE,
  RATE_LIMITED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  createAuthService,
  normalizeEmail,
  type AuthFailure,
  type AuthServiceDependencies,
  type LogoutResult,
} from "./service"
import {
  createSession,
  revokeSession,
  rotateSession,
  type SessionRecord,
} from "./sessions"
import { generateToken, hashToken } from "./tokens"
import {
  authEmailLogLine,
  buildResetEmailLink,
  buildVerifyEmailLink,
  isAuthEmailConfigured,
  resetPasswordMessage,
  sendAuthEmailViaResend,
  verifyEmailMessage,
  type AuthEmailMessage,
  type AuthEmailSender,
} from "./email"
import {
  enrollTotp,
  removeTotpFactor,
  verifyTotpEnrollment,
  type AuthActionStore,
  type MfaDeps,
} from "./mfa"

/**
 * Auth server-action logic without any Next.js request APIs.
 *
 * actions.ts supplies cookies/headers and a Postgres-backed store inside a
 * service transaction; tests supply an in-memory fake. Every message returned
 * here is deliberately fixed copy: provider errors and validation internals
 * are never surfaced, and account existence is never disclosed.
 */

export type ActionResult<T = null> =
  | { ok: true; data: T }
  | { ok: false; error: string }

export type SignInResult =
  | { ok: true; requiresMfa: boolean }
  | { ok: false; error: string }

export type MfaEnrollment = {
  factorId: string
  qrCode: string
  secret: string
}

export type AuthActionDeps = {
  store: AuthActionStore
  now?: () => Date
  emailSender?: AuthEmailSender
  siteUrl?: string
  service?: Partial<Omit<AuthServiceDependencies, "store">>
  mfa?: Partial<Omit<MfaDeps, "store">>
}

const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000

function currentTime(deps: AuthActionDeps): Date {
  return deps.now?.() ?? new Date()
}

function serviceFor(deps: AuthActionDeps) {
  return createAuthService({
    ...deps.service,
    store: deps.store,
    now: deps.now,
  })
}

function mfaDepsFor(deps: AuthActionDeps): MfaDeps {
  return {
    ...deps.mfa,
    store: deps.store,
    now: deps.now,
  }
}

export function actionErrorFromFailure(failure: AuthFailure): string {
  switch (failure.code) {
    case "invalid_credentials":
      return INVALID_CREDENTIALS_MESSAGE
    case "rate_limited":
      return RATE_LIMITED_MESSAGE
    case "invalid_token":
      return INVALID_TOKEN_MESSAGE
    case "session_expired":
    case "not_authenticated":
      return SESSION_EXPIRED_MESSAGE
    case "mfa_required":
      return MFA_REQUIRED_MESSAGE
    case "invalid_code":
      return INVALID_CODE_MESSAGE
    default:
      return failure.error || "Something went wrong. Please try again."
  }
}

/**
 * Sanitises the client-supplied address before it reaches an inet column.
 * Anything that is not a literal IP is discarded rather than passed through.
 */
export function normalizeClientIp(
  raw: string | null | undefined
): string | null {
  if (!raw) {
    return null
  }

  const first = raw.split(",")[0]?.trim() ?? ""
  return isIP(first) ? first : null
}

async function sendEmailSafe(
  deps: AuthActionDeps,
  purpose: "verify" | "reset",
  message: AuthEmailMessage
): Promise<void> {
  const sender = deps.emailSender ?? sendAuthEmailViaResend
  const result = await sender(message)

  if (!result.ok) {
    // Fixed line: never includes the token, link or provider body.
    console.warn(authEmailLogLine(purpose, result))
  }
}

// ---------------------------------------------------------------------------
// Credentials and session flows
// ---------------------------------------------------------------------------

export type SignInActionOutput = {
  result: SignInResult
  token?: string
  session?: SessionRecord
}

export async function signInAction(
  deps: AuthActionDeps,
  input: unknown,
  context: {
    ip?: string | null
    userAgent?: string | null
    existingToken?: string | null
  } = {}
): Promise<SignInActionOutput> {
  const parsed = signInSchema.safeParse(input)

  if (!parsed.success) {
    return {
      result: {
        ok: false,
        error: "Check the highlighted fields and try again.",
      },
    }
  }

  const login = await serviceFor(deps).login({
    email: parsed.data.email,
    password: parsed.data.password,
    ip: context.ip ?? null,
    userAgent: context.userAgent ?? null,
  })

  if (!login.ok) {
    return { result: { ok: false, error: actionErrorFromFailure(login) } }
  }

  // A fresh login rotates away any session token the browser was already
  // carrying, so a token captured before this sign-in cannot remain live.
  if (context.existingToken && context.existingToken !== login.token) {
    await revokeSession(deps.store, context.existingToken, currentTime(deps))
  }

  return {
    result: { ok: true, requiresMfa: login.requiresTotp },
    token: login.token,
    session: login.session,
  }
}

export type SignUpActionOutput = {
  result: ActionResult
  email: string | null
  next: string
}

export async function signUpAction(
  deps: AuthActionDeps,
  input: unknown,
  redirectTo?: string
): Promise<SignUpActionOutput> {
  const parsed = signUpSchema.safeParse(input)

  if (!parsed.success) {
    return {
      result: {
        ok: false,
        error: "Check the highlighted fields and try again.",
      },
      email: null,
      next: "/onboarding",
    }
  }

  const next = isSafeRelativePath(redirectTo) ? redirectTo : "/onboarding"
  const email = normalizeEmail(parsed.data.email)
  const registered = await serviceFor(deps).register({
    email,
    password: parsed.data.password,
    fullName: parsed.data.fullName,
    phone: parsed.data.phone,
  })

  if (!registered.ok) {
    return {
      result: { ok: false, error: actionErrorFromFailure(registered) },
      email: null,
      next,
    }
  }

  if (registered.emailVerificationToken) {
    const link = buildVerifyEmailLink({
      token: registered.emailVerificationToken,
      next,
      origin: deps.siteUrl,
    })

    await sendEmailSafe(deps, "verify", {
      ...verifyEmailMessage({ link, next }),
      to: email,
    })
  }

  // Duplicate address and fresh signup both return ok; only the server sees
  // whether a message was queued.
  return { result: { ok: true, data: null }, email, next }
}

export async function signOutAction(
  deps: AuthActionDeps,
  token: string | null | undefined
): Promise<LogoutResult> {
  if (!token) {
    return { ok: true, revoked: false }
  }

  return serviceFor(deps).logout({ token })
}

export async function resendVerificationEmailAction(
  deps: AuthActionDeps,
  input: unknown,
  next = "/onboarding"
): Promise<ActionResult> {
  const parsed = forgotPasswordSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, error: "Enter a valid email address." }
  }

  if (!deps.emailSender && !isAuthEmailConfigured()) {
    return {
      ok: false,
      error: "Email delivery is not configured (email_not_configured).",
    }
  }

  const email = normalizeEmail(parsed.data.email)
  const now = currentTime(deps)
  const user = await deps.store.findUserByEmail(email)

  if (user && user.emailVerifiedAt === null) {
    const token = generateToken()
    await deps.store.insertAuthToken({
      userId: user.id,
      purpose: "email_verify",
      tokenHash: hashToken(token),
      expiresAt: new Date(now.getTime() + EMAIL_VERIFY_TTL_MS),
      createdAt: now,
    })

    const link = buildVerifyEmailLink({
      token,
      next,
      origin: deps.siteUrl,
    })

    await sendEmailSafe(deps, "verify", {
      ...verifyEmailMessage({ link, next }),
      to: email,
    })
  }

  // Uniform success: an unknown or already-verified address gets the same
  // response and no email.
  return { ok: true, data: null }
}

export async function requestPasswordResetAction(
  deps: AuthActionDeps,
  input: unknown
): Promise<ActionResult> {
  const parsed = forgotPasswordSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, error: "Enter a valid email address." }
  }

  if (!deps.emailSender && !isAuthEmailConfigured()) {
    return {
      ok: false,
      error: "Email delivery is not configured (email_not_configured).",
    }
  }

  const email = normalizeEmail(parsed.data.email)
  const requested = await serviceFor(deps).requestPasswordReset({ email })

  if (!requested.ok) {
    return { ok: false, error: actionErrorFromFailure(requested) }
  }

  if (requested.resetToken) {
    const link = buildResetEmailLink({
      token: requested.resetToken,
      origin: deps.siteUrl,
    })

    await sendEmailSafe(deps, "reset", {
      ...resetPasswordMessage({ link }),
      to: email,
    })
  }

  return { ok: true, data: null }
}

export async function updatePasswordAction(
  deps: AuthActionDeps,
  input: unknown,
  resetToken: string | null | undefined
): Promise<ActionResult> {
  const parsed = resetPasswordSchema.safeParse(input)

  if (!parsed.success) {
    return {
      ok: false,
      error: "Check the highlighted fields and try again.",
    }
  }

  if (!resetToken) {
    return {
      ok: false,
      error: "Your reset link has expired. Request a new one.",
    }
  }

  const reset = await serviceFor(deps).resetPassword({
    token: resetToken,
    password: parsed.data.password,
  })

  if (!reset.ok) {
    return { ok: false, error: actionErrorFromFailure(reset) }
  }

  return { ok: true, data: null }
}

export type VerifyEmailLinkResult =
  | {
      ok: true
      userId: string
      token: string
      session: SessionRecord
      requiresTotp: boolean
    }
  | { ok: false; error: string }

export async function verifyEmailLinkAction(
  deps: AuthActionDeps,
  input: {
    token: string
    userAgent?: string | null
    ip?: string | null
  }
): Promise<VerifyEmailLinkResult> {
  const now = currentTime(deps)
  const verified = await serviceFor(deps).verifyEmail({ token: input.token })

  if (!verified.ok) {
    return { ok: false, error: actionErrorFromFailure(verified) }
  }

  const user = await deps.store.findUserById(verified.userId)

  if (!user) {
    return { ok: false, error: INVALID_TOKEN_MESSAGE }
  }

  const factor = await deps.store.findVerifiedTotpFactor(user.id)
  const requiresTotp = factor !== null && factor.verifiedAt !== null
  const created = await createSession(deps.store, {
    userId: user.id,
    now,
    pendingTotp: requiresTotp,
    userAgent: input.userAgent ?? null,
    ip: input.ip ?? null,
  })

  return {
    ok: true,
    userId: user.id,
    token: created.token,
    session: created.session,
    requiresTotp,
  }
}

export type ValidateResetTokenResult =
  | { ok: true; expiresAt: Date }
  | { ok: false }

export async function validateResetTokenAction(
  deps: AuthActionDeps,
  token: string | null | undefined
): Promise<ValidateResetTokenResult> {
  if (!token) {
    return { ok: false }
  }

  const now = currentTime(deps)
  const record = await deps.store.findAuthTokenByHash(hashToken(token))

  if (
    !record ||
    record.purpose !== "password_reset" ||
    record.usedAt !== null ||
    record.expiresAt.getTime() <= now.getTime()
  ) {
    return { ok: false }
  }

  return { ok: true, expiresAt: record.expiresAt }
}

// ---------------------------------------------------------------------------
// Two-factor authentication
// ---------------------------------------------------------------------------

export type VerifyMfaActionOutput = {
  result: ActionResult
  token?: string
  session?: SessionRecord
}

export async function verifyMfaAction(
  deps: AuthActionDeps,
  sessionToken: string | null | undefined,
  input: unknown
): Promise<VerifyMfaActionOutput> {
  const parsed = verifyCodeSchema.safeParse(input)

  if (!parsed.success) {
    return { result: { ok: false, error: "Enter the 6-digit code." } }
  }

  if (!sessionToken) {
    return {
      result: { ok: false, error: SESSION_EXPIRED_MESSAGE },
    }
  }

  const completed = await serviceFor(deps).completeTotpChallenge({
    token: sessionToken,
    code: parsed.data.code,
  })

  if (!completed.ok) {
    return {
      result: { ok: false, error: actionErrorFromFailure(completed) },
    }
  }

  return {
    result: { ok: true, data: null },
    token: completed.token,
    session: completed.session,
  }
}

export async function enrollMfaAction(
  deps: AuthActionDeps,
  sessionToken: string | null | undefined
): Promise<ActionResult<MfaEnrollment>> {
  if (!sessionToken) {
    return { ok: false, error: SESSION_EXPIRED_MESSAGE }
  }

  const enrolled = await enrollTotp(mfaDepsFor(deps), {
    token: sessionToken,
    now: currentTime(deps),
  })

  if (!enrolled.ok) {
    return { ok: false, error: actionErrorFromFailure(enrolled) }
  }

  return {
    ok: true,
    data: {
      factorId: enrolled.factorId,
      qrCode: enrolled.qrCode,
      secret: enrolled.secret,
    },
  }
}

export type VerifyEnrollmentActionOutput = {
  result: ActionResult
  token?: string
  session?: SessionRecord
}

export async function verifyEnrollmentAction(
  deps: AuthActionDeps,
  sessionToken: string | null | undefined,
  input: unknown
): Promise<VerifyEnrollmentActionOutput> {
  const parsed = verifyEnrollmentSchema.safeParse(input)

  if (!parsed.success) {
    return { result: { ok: false, error: "Enter the 6-digit code." } }
  }

  if (!sessionToken) {
    return { result: { ok: false, error: SESSION_EXPIRED_MESSAGE } }
  }

  const now = currentTime(deps)
  const verified = await verifyTotpEnrollment(mfaDepsFor(deps), {
    token: sessionToken,
    factorId: parsed.data.factorId,
    code: parsed.data.code,
    now,
  })

  if (!verified.ok) {
    return {
      result: { ok: false, error: actionErrorFromFailure(verified) },
    }
  }

  // Enabling a factor is a credential change, so the pre-enrolment token is
  // rotated away as well.
  const rotated = await rotateSession(deps.store, sessionToken, {
    now,
    pendingTotp: false,
  })

  if (!rotated.ok) {
    return {
      result: { ok: false, error: SESSION_EXPIRED_MESSAGE },
    }
  }

  return {
    result: { ok: true, data: null },
    token: rotated.token,
    session: rotated.session,
  }
}

export async function removeMfaFactorAction(
  deps: AuthActionDeps,
  sessionToken: string | null | undefined,
  input: { factorId?: unknown }
): Promise<ActionResult> {
  if (!sessionToken) {
    return { ok: false, error: SESSION_EXPIRED_MESSAGE }
  }

  const factorId =
    typeof input?.factorId === "string" ? input.factorId.trim() : ""

  if (factorId.length === 0) {
    return {
      ok: false,
      error: "That authenticator is no longer available.",
    }
  }

  const removed = await removeTotpFactor(mfaDepsFor(deps), {
    token: sessionToken,
    factorId,
    now: currentTime(deps),
  })

  if (!removed.ok) {
    return { ok: false, error: actionErrorFromFailure(removed) }
  }

  return { ok: true, data: null }
}

// ---------------------------------------------------------------------------
// Invitations (membership rows still live in the Phase C data layer)
// ---------------------------------------------------------------------------

export type InvitationRecord = {
  id: string
  workspaceId: string
  workspaceName: string
  workspaceSlug: string
  role: string
  email: string
  inviterName: string | null
  expiresAt: Date
  acceptedAt: Date | null
  revokedAt: Date | null
}

export interface InvitationGateway {
  findInvitationByTokenHash(tokenHash: string): Promise<InvitationRecord | null>
  acceptInvitation(input: {
    invitationId: string
    workspaceId: string
    userId: string
    role: string
    now: Date
  }): Promise<
    { ok: true; workspaceId: string } | { ok: false; reason: "invalid" | "error" }
  >
  declineInvitation(input: {
    invitationId: string
    now: Date
  }): Promise<{ ok: true } | { ok: false; reason: "invalid" | "error" }>
}

export type InvitationUser = {
  id: string
  email: string | null
}

export const INVITATION_INVALID_MESSAGE =
  "This invitation is invalid or has expired."
export const INVITATION_EMAIL_MISMATCH_MESSAGE =
  "Sign in with the email address this invitation was sent to."

function invitationIsLive(
  invitation: InvitationRecord,
  now: Date
): boolean {
  return (
    invitation.acceptedAt === null &&
    invitation.revokedAt === null &&
    invitation.expiresAt.getTime() > now.getTime()
  )
}

export function invitationMatchesEmail(
  invitation: InvitationRecord,
  user: InvitationUser
): boolean {
  const invitationEmail = invitation.email.trim().toLowerCase()
  const userEmail = (user.email ?? "").trim().toLowerCase()

  return invitationEmail.length > 0 && invitationEmail === userEmail
}

const INVITATION_ROLE_ORDER: Record<string, number> = {
  STAFF: 1,
  ADMIN: 2,
  OWNER: 3,
}

/** Accepting an invitation never lowers an existing workspace role. */
export function highestInvitationRole(
  existing: string | null | undefined,
  invited: string
): "OWNER" | "ADMIN" | "STAFF" {
  const existingRole = existing?.toUpperCase() ?? ""
  const next =
    (INVITATION_ROLE_ORDER[invited.toUpperCase()] ?? 1) >=
    (INVITATION_ROLE_ORDER[existingRole] ?? 0)
      ? invited.toUpperCase()
      : existingRole

  return next === "OWNER" || next === "ADMIN" ? next : "STAFF"
}

/**
 * The invitation accept/decline rules with the data write injected. The email
 * comparison is derived from the authenticated session user, never from a
 * caller-supplied address, so possessing a token cannot let somebody accept an
 * invitation addressed to another person.
 */
export async function acceptInvitationForUser(input: {
  gateway: InvitationGateway
  user: InvitationUser
  token: string
  now?: Date
}): Promise<ActionResult<{ workspaceId: string }>> {
  const now = input.now ?? new Date()
  const invitation = await input.gateway.findInvitationByTokenHash(
    hashInvitationToken(input.token)
  )

  if (!invitation || !invitationIsLive(invitation, now)) {
    return { ok: false, error: INVITATION_INVALID_MESSAGE }
  }

  if (!invitationMatchesEmail(invitation, input.user)) {
    return { ok: false, error: INVITATION_EMAIL_MISMATCH_MESSAGE }
  }

  const accepted = await input.gateway.acceptInvitation({
    invitationId: invitation.id,
    workspaceId: invitation.workspaceId,
    userId: input.user.id,
    role: invitation.role,
    now,
  })

  if (!accepted.ok) {
    return {
      ok: false,
      error:
        accepted.reason === "invalid"
          ? INVITATION_INVALID_MESSAGE
          : "Could not complete that request. Please try again.",
    }
  }

  return { ok: true, data: { workspaceId: accepted.workspaceId } }
}

export async function declineInvitationForUser(input: {
  gateway: InvitationGateway
  user: InvitationUser
  token: string
  now?: Date
}): Promise<ActionResult> {
  const now = input.now ?? new Date()
  const invitation = await input.gateway.findInvitationByTokenHash(
    hashInvitationToken(input.token)
  )

  if (!invitation || !invitationIsLive(invitation, now)) {
    return { ok: false, error: INVITATION_INVALID_MESSAGE }
  }

  if (!invitationMatchesEmail(invitation, input.user)) {
    return { ok: false, error: INVITATION_EMAIL_MISMATCH_MESSAGE }
  }

  const declined = await input.gateway.declineInvitation({
    invitationId: invitation.id,
    now,
  })

  if (!declined.ok) {
    return {
      ok: false,
      error:
        declined.reason === "invalid"
          ? INVITATION_INVALID_MESSAGE
          : "Could not complete that request. Please try again.",
    }
  }

  return { ok: true, data: null }
}
