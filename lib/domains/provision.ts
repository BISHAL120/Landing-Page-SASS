import type { QueryClient } from "../db/query"
import { withServiceTransaction } from "../db/tenant"
import { createLogger } from "../observability/log"
import {
  cloudflareConfigured,
  createCustomHostname,
  deleteCustomHostname,
  getCustomHostname,
} from "./cloudflare"
import {
  applyDomainProvisioningFromDb,
  claimDomainOperationsFromDb,
  settleDomainOperationFromDb,
  type ClaimedDomainOperation,
} from "./repository"

export type DomainProvisioningSummary = {
  claimed: number
  provisioned: number
  removed: number
  failed: number
  skipped: boolean
}

const log = createLogger({ component: "domains.provisioning" })

async function applyState(
  client: QueryClient,
  domainId: string,
  state: { providerReference: string; certificateStatus: string }
): Promise<void> {
  try {
    await applyDomainProvisioningFromDb(client, {
      domainId,
      providerReference: state.providerReference,
      certificateStatus: state.certificateStatus,
    })
  } catch (error) {
    log.failure("could not record the provider's state", error, { domainId })
  }
}

async function fulfil(
  client: QueryClient,
  operation: ClaimedDomainOperation
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (operation.kind === "REMOVE") {
    if (!operation.provider_reference) {
      return { ok: true }
    }

    return deleteCustomHostname(operation.provider_reference)
  }

  if (operation.provider_reference) {
    const existing = await getCustomHostname(operation.provider_reference)

    if (existing.ok) {
      await applyState(client, operation.domain_id, existing.state)
      return { ok: true }
    }
  }

  const created = await createCustomHostname(operation.hostname)

  if (!created.ok) {
    return created
  }

  await applyState(client, operation.domain_id, created.state)

  return { ok: true }
}

export async function processDomainOperationsWith(
  client: QueryClient,
  limit = 5
): Promise<DomainProvisioningSummary> {
  if (!cloudflareConfigured()) {
    return { claimed: 0, provisioned: 0, removed: 0, failed: 0, skipped: true }
  }

  let operations: ClaimedDomainOperation[]

  try {
    operations = await claimDomainOperationsFromDb(client, limit)
  } catch (error) {
    log.failure("could not claim domain operations", error)
    return { claimed: 0, provisioned: 0, removed: 0, failed: 0, skipped: false }
  }

  if (operations.length === 0) {
    return { claimed: 0, provisioned: 0, removed: 0, failed: 0, skipped: false }
  }

  let provisioned = 0
  let removed = 0
  let failed = 0

  for (const operation of operations) {
    const result = await fulfil(client, operation)

    try {
      await settleDomainOperationFromDb(client, {
        operationId: operation.operation_id,
        state: result.ok ? "READY" : "FAILED",
        ...(result.ok ? {} : { error: result.error }),
      })
    } catch (error) {
      log.failure("could not settle a domain operation", error, {
        operationId: operation.operation_id,
      })
    }

    if (!result.ok) {
      failed += 1
      continue
    }

    if (operation.kind === "REMOVE") {
      removed += 1
    } else {
      provisioned += 1
    }
  }

  return {
    claimed: operations.length,
    provisioned,
    removed,
    failed,
    skipped: false,
  }
}

export async function processDomainOperations(
  limit = 5
): Promise<DomainProvisioningSummary> {
  try {
    return await withServiceTransaction((client) =>
      processDomainOperationsWith(client, limit)
    )
  } catch (error) {
    log.failure("domain provisioning skipped", error)
    return { claimed: 0, provisioned: 0, removed: 0, failed: 0, skipped: false }
  }
}
