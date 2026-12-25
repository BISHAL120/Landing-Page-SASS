import {
  query,
  queryOne,
  rpc,
  rpcOne,
  type QueryClient,
} from "@/lib/db/query"
import { toIsoStringOrNull } from "@/lib/db/values"

import { DOMAIN_CNAME_TARGET } from "./dns"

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

export type AddedDomain = {
  domain_id: string
  hostname: string
  verification_token: string
}

export type DomainVerificationRecord = {
  id: string
  hostname: string
  verification_token: string | null
  type: string
}

export type ClaimedDomainOperation = {
  operation_id: string
  domain_id: string
  workspace_id: string
  kind: string
  attempts: number
  hostname: string
  provider_reference: string | null
}

type DomainRow = {
  id: string
  hostname: string
  type: string
  status: string
  is_canonical: boolean
  verified_at: unknown
  last_checked_at: unknown
  last_error: string | null
  verification_token: string | null
  certificate_status: string
}

export async function listStoreDomainsFromDb(
  client: QueryClient,
  storeId: string
): Promise<StoreDomain[]> {
  try {
    const rows = await query<DomainRow>(
      client,
      `select id, hostname, type, status, is_canonical, verified_at,
              last_checked_at, last_error, verification_token, certificate_status
       from public.domains
       where store_id = $1 and status <> 'REMOVED'
       order by type asc, created_at asc`,
      [storeId]
    )

    return rows.map((domain) => ({
      id: domain.id,
      hostname: domain.hostname,
      type: domain.type,
      status: domain.status,
      isCanonical: domain.is_canonical,
      verifiedAt: toIsoStringOrNull(domain.verified_at),
      lastCheckedAt: toIsoStringOrNull(domain.last_checked_at),
      lastError: domain.last_error,
      verificationToken: domain.verification_token,
      certificateStatus: domain.certificate_status,
      cnameTarget: DOMAIN_CNAME_TARGET,
    }))
  } catch (error) {
    console.error(
      "[domains] could not read the store's hostnames:",
      error instanceof Error ? error.message : String(error)
    )
    return []
  }
}

export async function addCustomDomainFromDb(
  client: QueryClient,
  input: { storeId: string; hostname: string }
): Promise<AddedDomain> {
  const row = await rpcOne<AddedDomain>(
    client,
    "add_custom_domain",
    [input.storeId, input.hostname]
  )

  if (!row) {
    throw new Error("no row")
  }

  return row
}

export async function findDomainForVerificationFromDb(
  client: QueryClient,
  domainId: string,
  storeId: string
): Promise<DomainVerificationRecord | null> {
  return queryOne<DomainVerificationRecord>(
    client,
    `select id, hostname, verification_token, type
     from public.domains
     where id = $1 and store_id = $2
     limit 1`,
    [domainId, storeId]
  )
}

export async function recordCustomDomainCheckFromDb(
  client: QueryClient,
  input: { domainId: string; verified: boolean; detail: string }
): Promise<void> {
  await rpc(client, "record_custom_domain_check", [
    input.domainId,
    input.verified,
    input.detail,
  ])
}

export async function setCanonicalDomainFromDb(
  client: QueryClient,
  domainId: string
): Promise<void> {
  await rpc(client, "set_canonical_domain", [domainId])
}

export async function removeCustomDomainFromDb(
  client: QueryClient,
  input: { domainId: string; reason: string }
): Promise<void> {
  await rpc(client, "remove_custom_domain", [
    input.domainId,
    input.reason,
  ])
}

export async function claimDomainOperationsFromDb(
  client: QueryClient,
  limit = 5
): Promise<ClaimedDomainOperation[]> {
  return rpc<ClaimedDomainOperation>(client, "claim_domain_operations", [limit])
}

export async function settleDomainOperationFromDb(
  client: QueryClient,
  input: { operationId: string; state: string; error?: string }
): Promise<void> {
  await rpc(client, "settle_domain_operation", [
    input.operationId,
    input.state,
    input.error ?? null,
  ])
}

export async function applyDomainProvisioningFromDb(
  client: QueryClient,
  input: {
    domainId: string
    providerReference: string
    certificateStatus: string
  }
): Promise<void> {
  await rpc(client, "apply_domain_provisioning", [
    input.domainId,
    input.providerReference,
    input.certificateStatus,
  ])
}
