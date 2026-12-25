"use server"

import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"

import { withServiceTransaction } from "@/lib/db/tenant"
import {
  SESSION_COOKIE_NAME,
  REMEMBER_ME_COOKIE,
  SIGNUP_EMAIL_COOKIE,
  RESET_TOKEN_COOKIE,
  isSessionTokenFormatValid,
} from "@/lib/auth/cookies"
import { createPgMfaStore } from "@/lib/auth/mfa-store"
import { createPgAuthStore } from "@/lib/auth/service"
import {
  sessionCookieOptions,
  sessionMaxAgeSeconds,
  type SessionRecord,
} from "@/lib/auth/sessions"
import {
  MFA_REQUIRED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
} from "@/lib/auth/service"
import {
  acceptInvitationForUser,
  declineInvitationForUser,
  enrollMfaAction,
  normalizeClientIp,
  removeMfaFactorAction,
  requestPasswordResetAction,
  resendVerificationEmailAction,
  signInAction,
  signOutAction,
  signUpAction,
  updatePasswordAction,
  verifyEnrollmentAction,
  verifyMfaAction,
  type ActionResult,
  type MfaEnrollment,
  type SignInResult,
} from "./action-core"
import { requireApiUser } from "./session"
import type { AuthActionStore } from "./mfa"

export type { ActionResult, MfaEnrollment, SignInResult }

function cookieSecure(): boolean {
  return process.env.NODE_ENV === "production"
}

async function withAuthStore<T>(
  run: (store: AuthActionStore) => Promise<T>
): Promise<T> {
  return withServiceTransaction((client) =>
    run({
      ...createPgAuthStore(client),
      ...createPgMfaStore(client),
    })
  )
}

async function readSessionToken(): Promise<string | null> {
  const cookieStore = await cookies()
  const value = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null

  return isSessionTokenFormatValid(value) ? value : null
}

async function setSessionCookie(
  token: string,
  session: Pick<SessionRecord, "expiresAt">,
  rememberMe: boolean
): Promise<void> {
  const cookieStore = await cookies()
  const options = sessionCookieOptions({
    maxAgeSeconds: sessionMaxAgeSeconds(session.expiresAt),
    secure: cookieSecure(),
  })

  const cookie = {
    name: options.name,
    value: token,
    httpOnly: options.httpOnly,
    secure: options.secure,
    sameSite: options.sameSite,
    path: options.path,
  }

  if (rememberMe) {
    cookieStore.set({ ...cookie, maxAge: options.maxAge })
  } else {
    // "Remember me" off: a browser-session cookie, not a persisted one.
    cookieStore.set(cookie)
  }
}

async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies()
  const options = sessionCookieOptions({
    maxAgeSeconds: 0,
    secure: cookieSecure(),
  })

  cookieStore.set({
    name: options.name,
    value: "",
    httpOnly: options.httpOnly,
    secure: options.secure,
    sameSite: options.sameSite,
    path: options.path,
    maxAge: 0,
  })
}

async function setRememberMePreference(rememberMe: boolean): Promise<void> {
  const cookieStore = await cookies()

  cookieStore.set(REMEMBER_ME_COOKIE, rememberMe ? "1" : "0", {
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    secure: cookieSecure(),
  })
}

async function shouldPersistSession(): Promise<boolean> {
  const cookieStore = await cookies()
  return cookieStore.get(REMEMBER_ME_COOKIE)?.value !== "0"
}

async function requestContext(): Promise<{
  ip: string | null
  userAgent: string | null
}> {
  const headerStore = await headers()

  return {
    ip: normalizeClientIp(
      headerStore.get("x-forwarded-for") ??
        headerStore.get("cf-connecting-ip")
    ),
    userAgent: headerStore.get("user-agent"),
  }
}

export async function signIn(input: unknown): Promise<SignInResult> {
  const cookieStore = await cookies()
  const existingToken = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null
  const context = await requestContext()
  const output = await withAuthStore((store) =>
    signInAction(
      { store },
      input,
      {
        ip: context.ip,
        userAgent: context.userAgent,
        existingToken: isSessionTokenFormatValid(existingToken)
          ? existingToken
          : null,
      }
    )
  )

  if (output.result.ok && output.token && output.session) {
    const rememberMe =
      typeof input === "object" &&
      input !== null &&
      (input as { rememberMe?: unknown }).rememberMe === true

    await setRememberMePreference(rememberMe)
    await setSessionCookie(output.token, output.session, rememberMe)
  }

  return output.result
}

export async function signUp(
  input: unknown,
  redirectTo?: string
): Promise<ActionResult> {
  const output = await withAuthStore((store) =>
    signUpAction({ store }, input, redirectTo)
  )

  if (output.result.ok && output.email) {
    const cookieStore = await cookies()

    cookieStore.set(SIGNUP_EMAIL_COOKIE, output.email, {
      path: "/verify-email",
      sameSite: "lax",
      httpOnly: true,
      secure: cookieSecure(),
      maxAge: 60 * 60,
    })
  }

  return output.result
}

export async function signOut(): Promise<void> {
  const cookieStore = await cookies()
  const raw = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null
  const token = isSessionTokenFormatValid(raw) ? raw : null

  await withAuthStore((store) => signOutAction({ store }, token))

  await clearSessionCookie()
  cookieStore.set(REMEMBER_ME_COOKIE, "", {
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    secure: cookieSecure(),
    maxAge: 0,
  })

  redirect("/login")
}

export async function resendVerificationEmail(
  input: unknown
): Promise<ActionResult> {
  return withAuthStore((store) =>
    resendVerificationEmailAction({ store }, input)
  )
}

export async function requestPasswordReset(
  input: unknown
): Promise<ActionResult> {
  return withAuthStore((store) =>
    requestPasswordResetAction({ store }, input)
  )
}

export async function updatePassword(input: unknown): Promise<ActionResult> {
  const cookieStore = await cookies()
  const resetToken = cookieStore.get(RESET_TOKEN_COOKIE)?.value ?? null
  const result = await withAuthStore((store) =>
    updatePasswordAction({ store }, input, resetToken)
  )

  if (
    result.ok ||
    result.error.includes("expired") ||
    result.error.includes("invalid")
  ) {
    cookieStore.set(RESET_TOKEN_COOKIE, "", {
      path: "/",
      sameSite: "lax",
      httpOnly: true,
      secure: cookieSecure(),
      maxAge: 0,
    })
  }

  return result
}

export async function enrollMfa(): Promise<ActionResult<MfaEnrollment>> {
  const token = await readSessionToken()

  return withAuthStore((store) => enrollMfaAction({ store }, token))
}

export async function verifyMfa(input: unknown): Promise<ActionResult> {
  const token = await readSessionToken()
  const output = await withAuthStore((store) =>
    verifyMfaAction({ store }, token, input)
  )

  if (output.result.ok && output.token && output.session) {
    await setSessionCookie(
      output.token,
      output.session,
      await shouldPersistSession()
    )
  }

  return output.result
}

export async function verifyEnrollment(input: unknown): Promise<ActionResult> {
  const token = await readSessionToken()
  const output = await withAuthStore((store) =>
    verifyEnrollmentAction({ store }, token, input)
  )

  if (output.result.ok && output.token && output.session) {
    await setSessionCookie(
      output.token,
      output.session,
      await shouldPersistSession()
    )
  }

  return output.result
}

export async function removeMfaFactor(input: {
  factorId: string
}): Promise<ActionResult> {
  const token = await readSessionToken()

  return withAuthStore((store) =>
    removeMfaFactorAction({ store }, token, input)
  )
}

function authRefusalMessage(
  reason: "unauthenticated" | "suspended" | "mfa_required"
): string {
  if (reason === "mfa_required") {
    return MFA_REQUIRED_MESSAGE
  }

  if (reason === "suspended") {
    return "This account is suspended."
  }

  return SESSION_EXPIRED_MESSAGE
}

export async function acceptInvitation(
  token: string
): Promise<ActionResult<{ workspaceId: string }>> {
  const auth = await requireApiUser()

  if (!auth.ok) {
    return { ok: false, error: authRefusalMessage(auth.reason) }
  }

  // Dynamic import keeps the invitation bridge isolated from the auth action
  // module itself.
  const { createNeonInvitationGateway } = await import("./invitation-neon")

  return acceptInvitationForUser({
    gateway: createNeonInvitationGateway(),
    user: { id: auth.user.id, email: auth.user.email },
    token,
  })
}

export async function declineInvitation(token: string): Promise<ActionResult> {
  const auth = await requireApiUser()

  if (!auth.ok) {
    return { ok: false, error: authRefusalMessage(auth.reason) }
  }

  const { createNeonInvitationGateway } = await import("./invitation-neon")

  return declineInvitationForUser({
    gateway: createNeonInvitationGateway(),
    user: { id: auth.user.id, email: auth.user.email },
    token,
  })
}
