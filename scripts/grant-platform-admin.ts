/**
 * Makes somebody a platform operator.
 *
 * The bootstrap problem: the admin panel is guarded by a check that nobody can
 * pass until an admin exists. This is the way in - a command somebody has to run,
 * rather than an email allowlist in an environment variable, because a variable
 * that silently grants platform-wide power is a worse thing to own.
 *
 *   pnpm admin:grant you@example.com
 *   pnpm admin:grant you@example.com --revoke
 */
import { createClient } from "@supabase/supabase-js"

import { loadTestConfig } from "../tests/helpers/env.ts"

const [email, ...flags] = process.argv.slice(2)
const revoke = flags.includes("--revoke")

if (!email || !email.includes("@")) {
  console.error("\nUsage: pnpm admin:grant <email> [--revoke]\n")
  process.exit(2)
}

const { url, serviceRoleKey } = loadTestConfig()
const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

const { data: profile, error: profileError } = await admin
  .from("profiles")
  .select("id, email")
  .ilike("email", email.trim())
  .maybeSingle()

if (profileError || !profile) {
  console.error(
    `\nNo account for ${email}. They have to sign up first - this grants a role, it does not create a user.\n`
  )
  process.exit(1)
}

if (revoke) {
  const { error } = await admin
    .from("platform_admins")
    .update({ revoked_at: new Date().toISOString() })
    .eq("user_id", profile.id)

  console.log(error ? `\nFailed: ${error.message}\n` : `\nRevoked for ${profile.email}.\n`)
  process.exit(error ? 1 : 0)
}

const { error } = await admin.from("platform_admins").upsert(
  {
    user_id: profile.id,
    email: profile.email,
    note: "Granted from the command line",
    revoked_at: null,
  },
  { onConflict: "user_id" }
)

if (error) {
  console.error(`\nFailed: ${error.message}\n`)
  process.exit(1)
}

console.log(`\n${profile.email} is now a platform operator.`)
console.log("The panel is at /admin, and it will not appear in any navigation.\n")
