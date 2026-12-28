/**
 * Auth email delivery on the existing Resend path.
 *
 * Same RESEND_API_KEY / EMAIL_SENDER / EMAIL_SENDER_NAME contract as
 * lib/events/handlers/email.ts and the invitation mailer. Auth messages are
 * transactional and must not be delayed behind the workspace outbox, which is
 * keyed by workspace and exists for post-commit events.
 *
 * Security invariant: a log line from this module never contains a token, a
 * verification/reset link, or the provider's response body. Those are the one
 * thing an emailed credential must never leak into logs.
 */

export type AuthEmailMessage = {
  to: string
  subject: string
  text: string
}

export type AuthEmailResult =
  | { ok: true }
  | { ok: false; error: "email_not_configured" | "delivery_failed" }

export type AuthEmailSender = (
  message: AuthEmailMessage
) => Promise<AuthEmailResult>

type EmailConfig = {
  apiKey: string
  sender: string
  senderName: string
}

function readConfig(): EmailConfig | null {
  const apiKey = process.env.RESEND_API_KEY?.trim()
  const sender = process.env.EMAIL_SENDER?.trim()
  const senderName = process.env.EMAIL_SENDER_NAME?.trim() || "Bikry"

  if (!apiKey || !sender) {
    return null
  }

  return { apiKey, sender, senderName }
}

export function isAuthEmailConfigured(): boolean {
  return readConfig() !== null
}

export async function sendAuthEmailViaResend(
  message: AuthEmailMessage
): Promise<AuthEmailResult> {
  const config = readConfig()

  if (!config) {
    return { ok: false, error: "email_not_configured" }
  }

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${config.senderName} <${config.sender}>`,
        to: message.to,
        subject: message.subject,
        text: message.text,
      }),
      signal: AbortSignal.timeout(15_000),
    })

    if (!response.ok) {
      // The body is provider text and is deliberately not surfaced or logged.
      return { ok: false, error: "delivery_failed" }
    }

    return { ok: true }
  } catch {
    return { ok: false, error: "delivery_failed" }
  }
}

/**
 * A safe log line for a failed/no-provider auth send. Takes only the purpose
 * and a fixed result code, so it cannot accidentally include a link or token.
 */
export function authEmailLogLine(
  purpose: "verify" | "reset",
  result: AuthEmailResult
): string {
  if (result.ok) {
    return `[auth] ${purpose} email sent`
  }

  if (result.error === "email_not_configured") {
    return `[auth] ${purpose} email not sent: email provider is not configured`
  }

  return `[auth] ${purpose} email not sent: provider delivery failed`
}

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(
    /\/+$/,
    ""
  )
}

export function buildVerifyEmailLink(input: {
  token: string
  next?: string | null
  origin?: string
}): string {
  const origin = (input.origin ?? siteUrl()).replace(/\/+$/, "")
  const params = new URLSearchParams({ purpose: "verify", token: input.token })

  if (input.next) {
    params.set("next", input.next)
  }

  return `${origin}/auth/callback?${params.toString()}`
}

export function buildResetEmailLink(input: {
  token: string
  origin?: string
}): string {
  const origin = (input.origin ?? siteUrl()).replace(/\/+$/, "")
  const params = new URLSearchParams({ purpose: "reset", token: input.token })

  return `${origin}/auth/callback?${params.toString()}`
}

export function verifyEmailMessage(input: {
  link: string
  next?: string | null
}): AuthEmailMessage {
  return {
    to: "",
    subject: "Confirm your email address",
    text:
      "Confirm your email address to finish setting up your Bikry account — the storefront platform for Bangladeshi sellers.\n\n" +
      `${input.link}\n\n` +
      "This link expires in 24 hours. If you did not create an account, you can ignore this email.",
  }
}

export function resetPasswordMessage(input: {
  link: string
}): AuthEmailMessage {
  return {
    to: "",
    subject: "Reset your password",
    text:
      "We received a request to reset your Bikry password (Bikry is the storefront platform for Bangladeshi sellers).\n\n" +
      `${input.link}\n\n` +
      "This link expires in 60 minutes and can be used once. If you did not request this, you can ignore this email.",
  }
}
