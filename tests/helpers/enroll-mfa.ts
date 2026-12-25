/**
 * Enrolls a TOTP factor for a user in the application-owned auth tables and
 * prints the secret.
 *
 * Replaces the removed Supabase Auth helper: the factor is stored encrypted in
 * public.auth_totp_factors, and the code an authenticator app produces is
 * verified by lib/auth/totp.ts.
 *
 *   node --env-file-if-exists=.env --env-file-if-exists=.env.local \
 *     --experimental-strip-types tests/helpers/enroll-mfa.ts <email>
 */
import { Pool } from "pg"

import { encryptTotpSecret } from "../../lib/auth/secret-box.ts"
import { generateTotpSecret } from "../../lib/auth/totp.ts"

const connectionString =
  process.env.DATABASE_URL_UNPOOLED?.trim() || process.env.DATABASE_URL?.trim()
const email = process.argv[2]?.trim().toLowerCase()

if (!connectionString) {
  console.error("Missing DATABASE_URL (or DATABASE_URL_UNPOOLED).")
  process.exit(2)
}

if (!email) {
  console.error("Usage: enroll-mfa.ts <email>")
  process.exit(2)
}

if (!process.env.AUTH_TOTP_ENCRYPTION_KEY?.trim()) {
  console.error("Missing AUTH_TOTP_ENCRYPTION_KEY.")
  process.exit(2)
}

const pool = new Pool({ connectionString })
const client = await pool.connect()

try {
  await client.query("begin")
  await client.query("select set_config($1, $2, true)", ["app.actor", "service"])

  const user = await client.query(
    "select id::text as id from public.auth_users where lower(email) = $1",
    [email]
  )
  const userId = (user.rows[0] as { id: string } | undefined)?.id

  if (!userId) {
    throw new Error(`No auth user for ${email}`)
  }

  await client.query(
    "delete from public.auth_totp_factors where user_id = $1 and verified_at is null",
    [userId]
  )

  const secret = generateTotpSecret()
  const factor = await client.query(
    `insert into public.auth_totp_factors (user_id, secret_encrypted)
     values ($1, $2)
     returning id::text as id`,
    [userId, encryptTotpSecret(secret)]
  )
  const factorId = (factor.rows[0] as { id: string }).id

  await client.query("commit")
  console.log(`factorId: ${factorId}`)
  console.log(`secret:   ${secret}`)
} catch (error) {
  await client.query("rollback").catch(() => {})
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  client.release()
  await pool.end()
}
