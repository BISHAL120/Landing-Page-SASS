/**
 * Enrolls a TOTP factor for a user and prints the secret.
 *
 * There is no MFA enrollment UI yet (it belongs with account settings in a
 * later phase), so this makes the 2FA sign-in flow testable now.
 *
 *   node --env-file=.env.local --experimental-strip-types tests/helpers/enroll-mfa.ts <email> <password>
 */
import { createClient } from "@supabase/supabase-js"

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY

if (!url || !anonKey) {
  console.error("Missing env. Is .env.local populated?")
  process.exit(2)
}
const [email, password] = process.argv.slice(2)

if (!email || !password) {
  console.error("Usage: enroll-mfa.ts <email> <password>")
  process.exit(2)
}

const supabase = createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

const { error: signInError } = await supabase.auth.signInWithPassword({
  email,
  password,
})

if (signInError) {
  console.error("Sign-in failed:", signInError.message)
  process.exit(1)
}

// Clear anything half-finished so repeated runs do not accumulate factors.
const { data: existing } = await supabase.auth.mfa.listFactors()

for (const factor of existing?.all ?? []) {
  if (factor.status === "unverified") {
    await supabase.auth.mfa.unenroll({ factorId: factor.id })
  }
}

const { data, error } = await supabase.auth.mfa.enroll({
  factorType: "totp",
  friendlyName: "Test Authenticator",
})

if (error || !data?.totp) {
  console.error("Enroll failed:", error?.message ?? "no totp returned")
  process.exit(1)
}

console.log(`factorId: ${data.id}`)
console.log(`secret:   ${data.totp.secret}`)
