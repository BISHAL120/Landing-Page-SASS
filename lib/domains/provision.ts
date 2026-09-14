import type { SupabaseClient } from "@supabase/supabase-js"

import { createLogger } from "../observability/log"
import { createServiceClient } from "../supabase/service"
import type { Database } from "../supabase/types"
import {
  cloudflareConfigured,
  createCustomHostname,
  deleteCustomHostname,
  getCustomHostname,
} from "./cloudflare"

/**
 * Fulfilling deferred domain operations (requirement 14.2).
 *
 * `add_custom_domain` records a request and performs nothing, so a provider
 * outage can never fail the merchant's action. This is what drains that ledger:
 * a custom hostname and its certificate on PROVISION, and removal at the provider
 * on REMOVE.
 *
 * Never throws. A provider failure is a failed operation, not a failed sweep -
 * the database owns the retry, and `settle_domain_operation` records what
 * happened so an operator can see it.
 */

export type DomainProvisioningSummary = {
  claimed: number
  provisioned: number
  removed: number
  failed: number
  /** True when no Cloudflare credentials are configured. */
  skipped: boolean
}

type ProvisioningClient = SupabaseClient<Database>

type ClaimedOperation = {
  operation_id: string
  domain_id: string
  workspace_id: string
  kind: string
  attempts: number
  hostname: string
  provider_reference: string | null
}

const log = createLogger({ component: "domains.provisioning" })

/**
 * Records the provider's verdict on a hostname.
 *
 * A failed write here is logged, not thrown: the operation is settled either
 * way, and the domain's own `last_error` is the operator-facing signal.
 */
async function applyState(
  client: ProvisioningClient,
  domainId: string,
  state: { providerReference: string; certificateStatus: string }
): Promise<void> {
  const { error } = await client.rpc("apply_domain_provisioning", {
    target_domain_id: domainId,
    p_provider_reference: state.providerReference,
    p_certificate_status: state.certificateStatus,
  })

  if (error) {
    log.failure("could not record the provider's state", error, { domainId })
  }
}

async function fulfil(
  client: ProvisioningClient,
  operation: ClaimedOperation
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (operation.kind === "REMOVE") {
    // Nothing at the provider means there is nothing to remove - a request for a
    // hostname that was never created is already satisfied.
    if (!operation.provider_reference) {
      return { ok: true }
    }

    return deleteCustomHostname(operation.provider_reference)
  }

  // A retry after a partial success already has the hostname; asking for it
  // again is what avoids a duplicate, and a PATCH-shaped refresh of the
  // certificate state.
  if (operation.provider_reference) {
    const existing = await getCustomHostname(operation.provider_reference)

    if (existing.ok) {
      await applyState(client, operation.domain_id, existing.state)
      return { ok: true }
    }

    // The provider no longer has it (removed out of band), so create it below.
  }

  const created = await createCustomHostname(operation.hostname)

  if (!created.ok) {
    return created
  }

  await applyState(client, operation.domain_id, created.state)

  return { ok: true }
}

/**
 * Drains what is due, with a client the caller already holds.
 *
 * The maintenance sweep passes the client it built, which keeps this in the
 * worker that already runs rather than a second process needing the same
 * credentials configured twice.
 */
export async function processDomainOperationsWith(
  client: ProvisioningClient,
  limit = 5
): Promise<DomainProvisioningSummary> {
  if (!cloudflareConfigured()) {
    // Absent configuration is a no-op rather than a failure: a deployment
    // without Cloudflare still records requests, and nothing is lost.
    return { claimed: 0, provisioned: 0, removed: 0, failed: 0, skipped: true }
  }

  const { data, error } = await client.rpc("claim_domain_operations", {
    p_limit: limit,
  })

  if (error) {
    log.failure("could not claim domain operations", error)
    return { claimed: 0, provisioned: 0, removed: 0, failed: 0, skipped: false }
  }

  const operations = (data ?? []) as ClaimedOperation[]

  if (operations.length === 0) {
    return { claimed: 0, provisioned: 0, removed: 0, failed: 0, skipped: false }
  }

  let provisioned = 0
  let removed = 0
  let failed = 0

  for (const operation of operations) {
    const result = await fulfil(client, operation)

    const { error: settleError } = await client.rpc("settle_domain_operation", {
      p_operation_id: operation.operation_id,
      p_state: result.ok ? "READY" : "FAILED",
      p_error: result.ok ? undefined : result.error,
    })

    if (settleError) {
      // The lease brings the row back, so this is a delay rather than a loss.
      log.failure("could not settle a domain operation", settleError, {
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

/**
 * The maintenance-sweep entry point.
 *
 * Called from the scheduled sweep, which is the only caller: provisioning is a
 * provider round trip per domain, and doing it inside the merchant's own request
 * would make their verification button hang on Cloudflare.
 */
export async function processDomainOperations(
  limit = 5
): Promise<DomainProvisioningSummary> {
  try {
    const client = createServiceClient() as ProvisioningClient

    return await processDomainOperationsWith(client, limit)
  } catch (error) {
    log.failure("domain provisioning skipped", error)
    return { claimed: 0, provisioned: 0, removed: 0, failed: 0, skipped: false }
  }
}
