import { getCurrentUser } from "@/lib/auth/session"
import { withControlPlaneTransaction } from "@/lib/db/tenant"

import {
  syncSectionInstallationsFromDb,
  type SectionInstallSync,
} from "./repository"

export type { SectionInstallSync } from "./repository"

export async function syncSectionInstallations(input: {
  workspaceId: string
  storeId: string
  registryKeys: readonly string[]
  newRegistryKeys: readonly string[]
}): Promise<SectionInstallSync> {
  const user = await getCurrentUser()

  if (!user) {
    return { decisions: {}, failed: true }
  }

  try {
    return await withControlPlaneTransaction(
      { userId: user.id, workspaceId: input.workspaceId, actor: "user" },
      (client) => syncSectionInstallationsFromDb(client, input)
    )
  } catch {
    return { decisions: {}, failed: true }
  }
}
