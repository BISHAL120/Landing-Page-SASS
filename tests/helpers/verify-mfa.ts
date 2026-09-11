/**
 * Verifies a pending TOTP factor so it becomes active.
 *
 * Enrollment alone leaves a factor `unverified`, which is ignored at sign-in.
 *
 *   node --env-file=.env.local --experimental-strip-types tests/helpers/verify-mfa.ts <email> <password> <factorId> <secret>
 */
import { createClient } from "@supabase/supabase-js"

import { generateTotp } from "./totp.ts"

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY

if (!url || !anonKey) {
  console.error("Missing env. Is .env.local populated?")
  process.exit(2)
}

const [email, password, factorId, secret] = process.argv.slice(2)

if (!email || !password || !factorId || !secret) {
  console.error("Usage: verify-mfa.ts <email> <password> <factorId> <secret>")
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

const { data: challenge, error: challengeError } =
  await supabase.auth.mfa.challenge({
    factorId,
  })

if (challengeError) {
  console.error("Challenge failed:", challengeError.message)
  process.exit(1)
}

const { error: verifyError } = await supabase.auth.mfa.verify({
  factorId,
  challengeId: challenge.id,
  code: generateTotp(secret),
})

if (verifyError) {
  console.error("Verify failed:", verifyError.message)
  process.exit(1)
}

const { data: factors } = await supabase.auth.mfa.listFactors()
const factor = factors?.all.find((candidate) => candidate.id === factorId)

console.log(`factorId: ${factorId}`)
console.log(`status:   ${factor?.status}`)
