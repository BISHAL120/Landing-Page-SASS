import { createBrowserClient } from "@supabase/ssr"

import { supabaseConfig } from "@/lib/supabase/config"
import type { Database } from "@/lib/supabase/types"

export function createClient() {
  return createBrowserClient<Database>(
    supabaseConfig.url,
    supabaseConfig.publishableKey
  )
}
