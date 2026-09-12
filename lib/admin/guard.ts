import { notFound } from "next/navigation"

import { requireUser, type SessionUser } from "@/lib/auth/session"
import { createClient } from "@/lib/supabase/server"

/**
 * The gate for the platform-operator area.
 *
 * `notFound()` rather than a redirect, and deliberately so: a redirect would
 * confirm the area exists to anyone who guessed the path, and a 404 says nothing.
 *
 * Unlike `requireWorkspaceBySlug` this is not scoped to a tenant, because the
 * thing being checked - "does this person run the platform" - is not a tenant
 * question. Workspace roles cannot express it.
 */
export async function requirePlatformAdmin(): Promise<SessionUser> {
  const user = await requireUser()
  const supabase = await createClient()

  const { data, error } = await supabase.rpc("is_platform_admin")

  if (error) {
    // Fails closed, unlike the order gate: refusing a genuine operator a page
    // they can retry is a smaller mistake than showing the panel to someone who
    // is not one.
    console.error("[admin] could not check platform admin status:", error.message)
    notFound()
  }

  if (data !== true) {
    notFound()
  }

  return user
}
