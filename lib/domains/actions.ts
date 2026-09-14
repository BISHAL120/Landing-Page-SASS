"use server"

import { revalidatePath, revalidateTag } from "next/cache"

import { STOREFRONT_CACHE_TAG } from "@/lib/storefront/resolve"
import { createClient } from "@/lib/supabase/server"
import { createServiceClient } from "@/lib/supabase/service"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"

import { DOMAIN_CNAME_TARGET, challengeRecordName, checkCustomDomain } from "./dns"

/**
 * Attaching, verifying, and detaching a custom domain.
 *
 * Authorization is `requireWorkspaceBySlug(slug, "domain.manage")`, and the
 * database re-checks membership and the plan inside every function it calls, so
 * neither the page nor the browser decides who may claim a hostname.
 */

export type DomainResult<T = null> =
  | { ok: true; data: T }
  | { ok: false; error: string }

function revalidateDomainSurfaces(workspaceSlug: string, storeId: string): void {
  revalidatePath(`/dashboard/${workspaceSlug}/stores/${storeId}`)
  revalidatePath(`/dashboard/${workspaceSlug}/stores/${storeId}/domains`)
  // The storefront resolver caches the canonical hostname, so a change to it has
  // to invalidate the cache the same way publishing does.
  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })
}

/**
 * Error codes worth passing through: the database writes the merchant-facing
 * words for a validation failure ("That domain is already in use"), and a
 * generic message would hide which field to change.
 */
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
  const { workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "domain.manage"
  )

  const supabase = await createClient()

  const { data, error } = await supabase.rpc("add_custom_domain", {
    target_store_id: input.storeId,
    p_hostname: input.hostname,
  })

  if (error || !data) {
    console.error("[domains] could not add the domain:", error?.message ?? "no row")
    return { ok: false, error: messageFor(error ?? { message: "no row" }) }
  }

  const row = data[0]

  revalidateDomainSurfaces(input.workspaceSlug, `${input.storeId}`)
  void workspace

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
}

/**
 * Runs the DNS check and records the result.
 *
 * The lookup happens here rather than in the database, because the database
 * cannot resolve DNS - so this action is the proof of ownership, and the
 * database function is only told the outcome (migration 20260925000009 withdrew
 * the direct grant that let a client assert it).
 *
 * The hostname and challenge token are read from the stored row, never from the
 * request: the read goes through the caller's own session, so RLS scopes it to
 * their workspace and a forged domain id cannot name another tenant's hostname.
 * What is checked is therefore what was actually registered.
 */
export async function verifyCustomDomain(input: {
  workspaceSlug: string
  storeId: string
  domainId: string
}): Promise<DomainResult<{ verified: boolean; detail: string }>> {
  await requireWorkspaceBySlug(input.workspaceSlug, "domain.manage")

  const supabase = await createClient()

  const { data: domain, error: readError } = await supabase
    .from("domains")
    .select("id, hostname, verification_token, type")
    .eq("id", input.domainId)
    .eq("store_id", input.storeId)
    .maybeSingle()

  if (readError || !domain) {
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

  // Recorded with the service role: the ownership proof is the lookup above, and
  // no client role may assert it.
  const service = createServiceClient()

  const { error } = await service.rpc("record_custom_domain_check", {
    target_domain_id: domain.id,
    p_verified: check.ok,
    p_detail: check.detail,
  })

  if (error) {
    console.error("[domains] could not record the check:", error.message)
    return { ok: false, error: messageFor(error) }
  }

  revalidateDomainSurfaces(input.workspaceSlug, input.storeId)

  return { ok: true, data: { verified: check.ok, detail: check.detail } }
}

export async function setCanonicalDomain(input: {
  workspaceSlug: string
  storeId: string
  domainId: string
}): Promise<DomainResult> {
  await requireWorkspaceBySlug(input.workspaceSlug, "domain.manage")

  const supabase = await createClient()

  const { error } = await supabase.rpc("set_canonical_domain", {
    target_domain_id: input.domainId,
  })

  if (error) {
    return { ok: false, error: messageFor(error) }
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
  await requireWorkspaceBySlug(input.workspaceSlug, "domain.manage")

  const supabase = await createClient()

  const { error } = await supabase.rpc("remove_custom_domain", {
    target_domain_id: input.domainId,
    p_reason: input.reason,
  })

  if (error) {
    return { ok: false, error: messageFor(error) }
  }

  revalidateDomainSurfaces(input.workspaceSlug, input.storeId)

  return { ok: true, data: null }
}
