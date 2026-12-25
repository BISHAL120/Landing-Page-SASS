"use server"

import { revalidatePath, revalidateTag } from "next/cache"

import { databaseError } from "@/lib/db/errors"
import { withServiceTransaction, withTenantTransaction } from "@/lib/db/tenant"
import { STOREFRONT_CACHE_TAG } from "@/lib/storefront/resolve"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

import { DOMAIN_CNAME_TARGET, challengeRecordName, checkCustomDomain } from "./dns"
import {
  addCustomDomainFromDb,
  findDomainForVerificationFromDb,
  recordCustomDomainCheckFromDb,
  removeCustomDomainFromDb,
  setCanonicalDomainFromDb,
} from "./repository"

export type DomainResult<T = null> =
  | { ok: true; data: T }
  | { ok: false; error: string }

function revalidateDomainSurfaces(workspaceSlug: string, storeId: string): void {
  revalidatePath(`/dashboard/${workspaceSlug}/stores/${storeId}`)
  revalidatePath(`/dashboard/${workspaceSlug}/stores/${storeId}/domains`)
  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })
}

function messageFor(error: { code?: string; message: string }): string {
  if (error.code === "22023" || error.code === "42501") {
    return error.message
  }

  return "Something went wrong. Try again in a moment."
}

export async function addCustomDomain(input: {
  workspaceSlug: string
  storeId: string
  hostname: string
}): Promise<
  DomainResult<{
    domainId: string
    hostname: string
    token: string
    recordName: string
    cnameTarget: string
  }>
> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "domain.manage"
  )

  try {
    const row = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        addCustomDomainFromDb(client, {
          storeId: input.storeId,
          hostname: input.hostname,
        })
    )

    revalidateDomainSurfaces(input.workspaceSlug, `${input.storeId}`)

    return {
      ok: true,
      data: {
        domainId: row.domain_id,
        hostname: row.hostname,
        token: row.verification_token,
        recordName: challengeRecordName(row.hostname),
        cnameTarget: DOMAIN_CNAME_TARGET,
      },
    }
  } catch (error) {
    const info = databaseError(error)
    console.error("[domains] could not add the domain:", info.message)
    return { ok: false, error: messageFor(info) }
  }
}

export async function verifyCustomDomain(input: {
  workspaceSlug: string
  storeId: string
  domainId: string
}): Promise<DomainResult<{ verified: boolean; detail: string }>> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "domain.manage"
  )

  let domain: Awaited<ReturnType<typeof findDomainForVerificationFromDb>>

  try {
    domain = await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        findDomainForVerificationFromDb(client, input.domainId, input.storeId)
    )
  } catch {
    domain = null
  }

  if (!domain) {
    return {
      ok: false,
      error: "That domain could not be found for this store.",
    }
  }

  if (domain.type !== "CUSTOM" || !domain.verification_token) {
    return {
      ok: false,
      error: "That hostname is not a custom domain awaiting verification.",
    }
  }

  const check = await checkCustomDomain({
    hostname: domain.hostname,
    token: domain.verification_token,
  })

  try {
    await withServiceTransaction(
      (client) =>
        recordCustomDomainCheckFromDb(client, {
          domainId: domain.id,
          verified: check.ok,
          detail: check.detail,
        }),
      { workspaceId: workspace.id }
    )
  } catch (error) {
    const info = databaseError(error)
    console.error("[domains] could not record the check:", info.message)
    return { ok: false, error: messageFor(info) }
  }

  revalidateDomainSurfaces(input.workspaceSlug, input.storeId)

  return { ok: true, data: { verified: check.ok, detail: check.detail } }
}

export async function setCanonicalDomain(input: {
  workspaceSlug: string
  storeId: string
  domainId: string
}): Promise<DomainResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "domain.manage"
  )

  try {
    await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) => setCanonicalDomainFromDb(client, input.domainId)
    )
  } catch (error) {
    return { ok: false, error: messageFor(databaseError(error)) }
  }

  revalidateDomainSurfaces(input.workspaceSlug, input.storeId)

  return { ok: true, data: null }
}

export async function removeCustomDomain(input: {
  workspaceSlug: string
  storeId: string
  domainId: string
  reason: string
}): Promise<DomainResult> {
  const { user, workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "domain.manage"
  )

  try {
    await withTenantTransaction(
      { userId: user.id, workspaceId: workspace.id, actor: "user" },
      (client) =>
        removeCustomDomainFromDb(client, {
          domainId: input.domainId,
          reason: input.reason,
        })
    )
  } catch (error) {
    return { ok: false, error: messageFor(databaseError(error)) }
  }

  revalidateDomainSurfaces(input.workspaceSlug, input.storeId)

  return { ok: true, data: null }
}
