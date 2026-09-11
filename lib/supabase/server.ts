import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"

import { supabaseConfig } from "@/lib/supabase/config"
import type { Database } from "@/lib/supabase/types"

/**
 * Supabase client for Server Components, Server Actions and Route Handlers.
 *
 * `cookies()` is async in Next.js 16 - forgetting the await returns a Promise
 * and every query silently runs unauthenticated.
 */
export async function createClient() {
  const cookieStore = await cookies()

  return createServerClient<Database>(
    supabaseConfig.url,
    supabaseConfig.publishableKey,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options)
            }
          } catch {
            // Server Components cannot write cookies. This is safe to ignore
            // because proxy.ts refreshes the session on every request.
          }
        },
      },
    }
  )
}
