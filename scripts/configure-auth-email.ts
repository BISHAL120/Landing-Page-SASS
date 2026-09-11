/**
 * Applies the auth email configuration to a hosted Supabase project.
 *
 * Why this is a script and not a README step: `supabase/config.toml` only
 * configures the local stack, so every hosted project silently runs on
 * Supabase's built-in mailer. That provider is capped at 2 emails per hour for
 * the whole project - signup verification, password reset and invitations all
 * share it - and the cap is not adjustable without custom SMTP. The failure is
 * a 429 that only appears once somebody is already stuck.
 *
 * Safe to re-run: it sets the same values every time.
 *
 *   pnpm configure:email
 */
import { createInterface } from "node:readline/promises"

const RESEND_SMTP = {
  host: "smtp.resend.com",
  // The Management API types this as a string, not a number; sending a number
  // is rejected with "expected string, received number".
  port: "465",
  // Resend's SMTP username is literally "resend"; the password is the API key.
  user: "resend",
} as const

/**
 * Raised from the 2/hour default. Only takes effect once SMTP is configured,
 * which is the same request.
 */
const EMAIL_RATE_LIMIT_PER_HOUR = 30

function requireEnv(name: string): string {
  const value = process.env[name]

  if (!value) {
    console.error(
      `\nMissing ${name}.\n` +
        `Add it to .env (see .env.example) and run this again.\n`
    )
    process.exit(2)
  }

  return value
}

/**
 * Masks a secret so it can be echoed back for confirmation.
 *
 * Shows only the length. Revealing the first and last four characters put a
 * usable fingerprint of the API key into terminal scrollback and CI logs, and
 * adds nothing to the question "is this the key I meant?".
 */
function mask(secret: string): string {
  return `[${secret.length} characters]`
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })

  try {
    const answer = await rl.question(`${question} [y/N] `)

    return answer.trim().toLowerCase() === "y"
  } finally {
    rl.close()
  }
}

async function main() {
  const accessToken = requireEnv("SUPABASE_ACCESS_TOKEN")
  const supabaseUrl = requireEnv("NEXT_PUBLIC_SUPABASE_URL")
  const apiKey = requireEnv("RESEND_API_KEY")
  const sender = requireEnv("EMAIL_SENDER")
  const senderName = process.env.EMAIL_SENDER_NAME ?? "LaunchLayer"

  const projectRef = supabaseUrl.match(
    /^https:\/\/([a-z0-9]+)\.supabase\.co/
  )?.[1]

  if (!projectRef) {
    console.error(
      `\nNEXT_PUBLIC_SUPABASE_URL does not look like a hosted project: ${supabaseUrl}\n` +
        `This script only applies to hosted projects.\n`
    )
    process.exit(2)
  }

  if (!sender.includes("@")) {
    console.error(`\nEMAIL_SENDER must be an email address, got: ${sender}\n`)
    process.exit(2)
  }

  console.log("\nThis will set the following on project " + projectRef + ":\n")
  console.log(`  SMTP host        ${RESEND_SMTP.host}:${RESEND_SMTP.port}`)
  console.log(`  SMTP user        ${RESEND_SMTP.user}`)
  console.log(`  SMTP password    ${mask(apiKey)}`)
  console.log(`  Sender           ${senderName} <${sender}>`)
  console.log(`  Email rate limit ${EMAIL_RATE_LIMIT_PER_HOUR}/hour (was 2)\n`)
  console.log(
    "The sender domain must already be verified in Resend. Until it is,\n" +
      "Resend only delivers to the address on your own Resend account.\n"
  )

  if (!process.argv.includes("--yes")) {
    const proceed = await confirm("Apply this now?")

    if (!proceed) {
      console.log("Nothing changed.")
      return
    }
  }

  let response: Response

  try {
    response = await fetch(
      `https://api.supabase.com/v1/projects/${projectRef}/config/auth`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          smtp_host: RESEND_SMTP.host,
          smtp_port: RESEND_SMTP.port,
          smtp_user: RESEND_SMTP.user,
          smtp_pass: apiKey,
          smtp_admin_email: sender,
          smtp_sender_name: senderName,
          rate_limit_email_sent: EMAIL_RATE_LIMIT_PER_HOUR,
        }),
        // Without a timeout a hung Management API leaves the script sitting
        // there with no output, which reads as "it worked".
        signal: AbortSignal.timeout(15_000),
      }
    )
  } catch (error) {
    console.error(
      `\nCould not reach the Supabase Management API: ${
        error instanceof Error ? error.message : String(error)
      }\nNothing was changed.\n`
    )
    process.exit(1)
  }

  if (!response.ok) {
    const body = await response.text()
    console.error(`\nFailed (${response.status}): ${body}\n`)
    process.exit(1)
  }

  const result = (await response.json()) as Record<string, unknown>

  console.log("\nApplied. Project now reports:\n")
  console.log(`  smtp_host            ${result.smtp_host ?? "(unset)"}`)
  console.log(`  smtp_admin_email     ${result.smtp_admin_email ?? "(unset)"}`)
  console.log(
    `  rate_limit_email_sent ${String(result.rate_limit_email_sent ?? "(unset)")}`
  )
  console.log(
    "\nSend yourself a password reset to confirm delivery before relying on it.\n"
  )
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
