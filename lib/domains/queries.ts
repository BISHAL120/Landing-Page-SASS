import { createClient } from "@/lib/supabase/server"

import { DOMAIN_CNAME_TARGET } from "./dns"

/**
 * A store's hostnames, for the dashboard.
 *
 * Reads as the caller, so Row Level Security decides what is visible. The
 * challenge token is a member-visible column: it is what the merchant has to
 * publish, not a secret the platform keeps from them.
 */
export type StoreDomain = {
  id: string
  hostname: string
  type: string
  status: string
  isCanonical: boolean
  verifiedAt: string | null
  lastCheckedAt: string | null
  lastError: string | null
  verificationToken: string | null
  certificateStatus: string
  cnameTarget: string
}

export async function listStoreDomains(storeId: string): Promise<StoreDomain[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("domains")
    .select(
      "id, hostname, type, status, is_canonical, verified_at, last_checked_at, last_error, verification_token, certificate_status"
    )
    .eq("store_id", storeId)
    .neq("status", "REMOVED")
    .order("type", { ascending: true })
    .order("created_at", { ascending: true })

  if (error) {
    console.error("[domains] could not read the store's hostnames:", error.message)
    return []
  }

  return (data ?? []).map((domain) => ({
    id: domain.id,
    hostname: domain.hostname,
    type: domain.type,
    status: domain.status,
    isCanonical: domain.is_canonical,
    verifiedAt: domain.verified_at,
    lastCheckedAt: domain.last_checked_at,
    lastError: domain.last_error,
    verificationToken: domain.verification_token,
    certificateStatus: domain.certificate_status,
    cnameTarget: DOMAIN_CNAME_TARGET,
  }))
}
