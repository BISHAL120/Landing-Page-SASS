import { getCurrentUser } from "@/lib/auth/session"
import { withTenantTransaction } from "@/lib/db/tenant"

import { listStoreDomainsFromDb, type StoreDomain } from "./repository"

export type { StoreDomain } from "./repository"

export async function listStoreDomains(storeId: string): Promise<StoreDomain[]> {
  const user = await getCurrentUser()

  if (!user) {
    return []
  }

  try {
    return await withTenantTransaction(
      { userId: user.id, actor: "user" },
      (client) => listStoreDomainsFromDb(client, storeId)
    )
  } catch {
    return []
  }
}
