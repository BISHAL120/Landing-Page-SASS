/**
 * Makes somebody a platform operator.
 *
 * Writes the control-plane flag on `auth_users.is_platform_admin` (read by the
 * app guard) and mirrors it into the `platform_admins` ledger (read by SQL
 * `is_platform_admin()` policies) in one transaction over the direct
 * `DATABASE_URL_UNPOOLED` connection. The direct connection is used rather than
 * the pooler because the auth tables have FORCE RLS and the transaction carries
 * the service actor claim itself.
 *
 *   pnpm admin:grant you@example.com --confirm
 *   pnpm admin:grant you@example.com --revoke --confirm
 *
 * Nothing is changed without `--confirm`, and the connection string is never
 * echoed in output or error messages.
 */
import { Client } from "pg"

const args = process.argv.slice(2)
const email = args.find((arg) => !arg.startsWith("--"))
const flags = new Set(args.filter((arg) => arg.startsWith("--")))
const revoke = flags.has("--revoke")
const confirmed = flags.has("--confirm") || flags.has("--yes")

const USAGE =
  "\nUsage: pnpm admin:grant <email> [--revoke] --confirm\n\n" +
  "Grants or revokes platform-operator access. Pass --confirm to apply the change.\n"

if (!email || !email.includes("@")) {
  console.error(USAGE)
  process.exit(2)
}

const emailAddress: string = email

function connectionStringOrExit(): string {
  const connectionString = process.env.DATABASE_URL_UNPOOLED?.trim()

  if (!connectionString) {
    console.error(
      "DATABASE_URL_UNPOOLED is not set. This script uses the direct (non-pooler) " +
        "Neon connection string - see .env.example."
    )
    process.exit(2)
  }

  return connectionString
}

function redact(message: string, connectionString: string): string {
  return message.replaceAll(connectionString, "[DATABASE_URL_UNPOOLED]")
}

async function main(): Promise<void> {
  if (!confirmed) {
    console.error(
      `Refusing to ${revoke ? "revoke" : "grant"} platform access for ${emailAddress.trim()} without --confirm.`
    )
    console.error(USAGE)
    process.exit(2)
  }

  const connectionString = connectionStringOrExit()
  const client = new Client({
    connectionString,
    application_name: "bikry-admin-grant",
  })

  await client.connect()

  try {
    await client.query("BEGIN")
    await client.query("select set_config($1, $2, true)", [
      "app.actor",
      "service",
    ])

    const userResult = await client.query<{ id: string; email: string }>(
      `select id, email
       from public.auth_users
       where lower(email) = lower($1)
       limit 1`,
      [emailAddress.trim()]
    )

    const user = userResult.rows[0]

    if (!user) {
      await client.query("ROLLBACK")
      console.error(
        `\nNo account for ${emailAddress}. They have to sign up first - this grants a role, it does not create a user.\n`
      )
      process.exit(1)
    }

    if (revoke) {
      await client.query(
        `update public.auth_users
         set is_platform_admin = false
         where id = $1`,
        [user.id]
      )
      await client.query(
        `update public.platform_admins
         set revoked_at = now()
         where user_id = $1 and revoked_at is null`,
        [user.id]
      )
      await client.query("COMMIT")

      console.log(`\nRevoked for ${user.email}.\n`)
      return
    }

    const profileResult = await client.query<{ id: string }>(
      `select id from public.profiles where id = $1 limit 1`,
      [user.id]
    )

    if (!profileResult.rows[0]) {
      await client.query("ROLLBACK")
      console.error(
        `\nNo profile for ${user.email}. They have to finish signing up first.\n`
      )
      process.exit(1)
    }

    await client.query(
      `update public.auth_users
       set is_platform_admin = true
       where id = $1`,
      [user.id]
    )
    await client.query(
      `insert into public.platform_admins (user_id, email, note, revoked_at)
       values ($1, $2, $3, null)
       on conflict (user_id) do update
         set email = excluded.email,
             note = excluded.note,
             revoked_at = null`,
      [user.id, user.email, "Granted from the command line"]
    )
    await client.query("COMMIT")

    console.log(`\n${user.email} is now a platform operator.`)
    console.log("The panel is at /admin, and it will not appear in any navigation.\n")
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {})

    const message =
      error instanceof Error ? error.message : String(error)
    console.error(`\nFailed: ${redact(message, connectionString)}\n`)
    process.exit(1)
  } finally {
    await client.end().catch(() => {})
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(redact(message, process.env.DATABASE_URL_UNPOOLED?.trim() ?? ""))
  process.exit(1)
})
