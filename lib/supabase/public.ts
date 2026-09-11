import { createClient as createSupabaseClient } from "@supabase/supabase-js"

import { supabaseConfig } from "./config"
import type { Database } from "./types"

/**
 * An anonymous Supabase client for public reads.
 *
 * The storefront must not read the visitor's cookies: every visitor sees the
 * same published page, and a cache scope is not allowed to touch request state
 * at all (`unstable_cache` rejects it). Using the publishable key means these
 * queries run as `anon`, which is granted exactly one function —
 * `resolve_storefront` — and nothing else.
 *
 * Reused across calls: the client is stateless and holds no session, so
 * rebuilding it per request would only add allocation.
 */
let client: ReturnType<typeof createSupabaseClient<Database>> | null = null

export function createPublicClient() {
  client ??= createSupabaseClient<Database>(
    supabaseConfig.url,
    supabaseConfig.publishableKey,
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { "X-Client-Info": "launchlayer-storefront" } },
    }
  )

  return client
}
