import { createClient as createSupabaseClient } from "@supabase/supabase-js"

import { supabaseConfig } from "./config"
import type { Database } from "./types"

/**
 * A service-role Supabase client. Server code only.
 *
 * RLS is bypassed, so this is only for work that genuinely has no user behind it:
 * a shopper checking out on a published storefront, and a payment provider
 * calling back. Every other path in the app uses the caller's own session.
 *
 * Nothing stops a module importing this one, so the discipline is the key
 * itself: `SUPABASE_SERVICE_ROLE_KEY` has no `NEXT_PUBLIC_` prefix, which means
 * Next never inlines it into a client bundle. A client component that imported
 * this would fail at build time rather than shipping the key.
 *
 * The functions it calls are the real boundary. `create_order` derives the price
 * from the database and `apply_payment_result` refuses anything that does not
 * come from a verified provider result, so holding this key does not by itself
 * grant the ability to invent an order or a payment.
 */
let client: ReturnType<typeof createSupabaseClient<Database>> | null = null

export function createServiceClient() {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!serviceRoleKey) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY is not set. Checkout and payment callbacks " +
        "cannot run without it - see .env.example."
    )
  }

  client ??= createSupabaseClient<Database>(supabaseConfig.url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "launchlayer-server" } },
  })

  return client
}
