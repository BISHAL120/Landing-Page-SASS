import { createClient } from "@/lib/supabase/server"

/**
 * The operator's view of conversion delivery (requirement 19.3).
 *
 * Reads as the caller, so the platform-admin policy on `conversion_deliveries`
 * is what returns rows. The integration's token is not reachable from here at
 * all - not because this query avoids it, but because no client role holds that
 * column.
 */

export type AdminConversionDelivery = {
  id: string
  provider: string
  status: string
  attempts: number
  lastError: string | null
  createdAt: string
  deliveredAt: string | null
  storeId: string
  storeName: string
  workspaceName: string | null
}

export type ConversionDeliveryPage = {
  deliveries: AdminConversionDelivery[]
  total: number
  /** Counts for the attention header. */
  summary: { pending: number; failed: number; delivered: number }
}

const PAGE_SIZE = 25

export async function listConversionDeliveries({
  status,
  offset = 0,
}: {
  status?: string
  offset?: number
}): Promise<ConversionDeliveryPage> {
  const supabase = await createClient()

  let query = supabase
    .from("conversion_deliveries")
    .select(
      "id, provider, status, attempts, last_error, created_at, delivered_at, store_id, stores(name, workspaces(name))",
      { count: "exact" }
    )
    .order("created_at", { ascending: false })
    .range(offset, offset + PAGE_SIZE - 1)

  if (status) {
    query = query.eq("status", status as "PENDING" | "DELIVERED" | "FAILED")
  }

  const [result, pending, failed, delivered] = await Promise.all([
    query,
    supabase
      .from("conversion_deliveries")
      .select("id", { count: "exact", head: true })
      .eq("status", "PENDING"),
    supabase
      .from("conversion_deliveries")
      .select("id", { count: "exact", head: true })
      .eq("status", "FAILED"),
    supabase
      .from("conversion_deliveries")
      .select("id", { count: "exact", head: true })
      .eq("status", "DELIVERED"),
  ])

  const rows = (result.data ?? []) as unknown as {
    id: string
    provider: string
    status: string
    attempts: number
    last_error: string | null
    created_at: string
    delivered_at: string | null
    store_id: string
    stores: { name: string; workspaces: { name: string } | null } | null
  }[]

  return {
    deliveries: rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      status: row.status,
      attempts: row.attempts,
      lastError: row.last_error,
      createdAt: row.created_at,
      deliveredAt: row.delivered_at,
      storeId: row.store_id,
      storeName: row.stores?.name ?? "Unknown store",
      workspaceName: row.stores?.workspaces?.name ?? null,
    })),
    total: result.count ?? 0,
    summary: {
      pending: pending.count ?? 0,
      failed: failed.count ?? 0,
      delivered: delivered.count ?? 0,
    },
  }
}
