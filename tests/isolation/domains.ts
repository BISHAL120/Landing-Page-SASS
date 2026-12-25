/**
 * Custom-domain lifecycle tests (requirement 14.2).
 *
 * The cases that matter are the ones that cross a tenant boundary or a plan:
 * claiming a hostname that belongs to somebody else, attaching a domain without
 * the entitlement, activating one without proving ownership, or ending up with
 * two canonical hostnames for one store.
 *
 *   pnpm legacy:domains
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "domain-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

/** What `claim_domain_operations` returns, for the assertions below. */
type ClaimedDomainOperation = {
  operation_id: string
  domain_id: string
  kind: string
  attempts: number
  hostname: string
}

function asOperations(rows: unknown): ClaimedDomainOperation[] {
  return (rows ?? []) as ClaimedDomainOperation[]
}

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  storeId: string
}

async function createUser(name: string) {
  const email = `domain-${name}-${RUN_ID}@example.com`

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: `${name} Tester` },
  })

  if (error || !created.user) {
    throw new Error(`could not create ${name}: ${error?.message}`)
  }

  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  })

  if (signInError) {
    throw new Error(`could not sign in ${name}: ${signInError.message}`)
  }

  return { userId: created.user.id, email, client }
}

async function createFixture(name: string): Promise<Fixture> {
  const owner = await createUser(name)

  const { data: workspace, error: workspaceError } = await owner.client.rpc(
    "create_workspace",
    { workspace_name: `${name} Workspace`, workspace_slug: `${name}-dom-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  const { data: store, error: storeError } = await owner.client.rpc("create_store", {
    target_workspace_id: workspace.id,
    store_name: `${name} Store`,
    store_subdomain: `${name}-dom-${RUN_ID}`,
  })

  if (storeError || !store) {
    throw new Error(`could not create store: ${storeError?.message}`)
  }

  return {
    userId: owner.userId,
    client: owner.client,
    workspaceId: workspace.id,
    storeId: store.id,
  }
}

/** The plan entitlement the lifecycle checks, granted directly for the test. */
async function grantCustomDomains(workspaceId: string) {
  const { error } = await admin.from("entitlement_grants").insert({
    workspace_id: workspaceId,
    feature_key: "domains.custom",
    value: true,
    reason: "domain test grant",
  })

  if (error) {
    throw new Error(`could not grant custom domains: ${error.message}`)
  }
}

async function canonicalHostname(storeId: string): Promise<string | null> {
  const { data } = await admin
    .from("domains")
    .select("hostname")
    .eq("store_id", storeId)
    .eq("is_canonical", true)
    .maybeSingle()

  return data?.hostname ?? null
}

async function main() {
  console.log(`Domain test (${config.target})\n`)

  let owner: Fixture | undefined
  let outsider: Fixture | undefined
  let staffUserId: string | undefined

  try {
    owner = await createFixture("owner")
    outsider = await createFixture("outsider")

    let customDomainId = ""

    // -----------------------------------------------------------------------
    // The plan gate
    // -----------------------------------------------------------------------

    const { error: noPlanError } = await owner.client.rpc("add_custom_domain", {
      target_store_id: owner.storeId,
      p_hostname: `shop-${RUN_ID}.example.com`,
    })

    check(
      "a plan without custom domains is refused",
      noPlanError?.code === "42501",
      noPlanError?.code ?? noPlanError?.message
    )

    await grantCustomDomains(owner.workspaceId)

    // -----------------------------------------------------------------------
    // Adding
    // -----------------------------------------------------------------------

    const hostname = `shop-${RUN_ID}.example.com`

    const { data: added, error: addError } = await owner.client.rpc(
      "add_custom_domain",
      { target_store_id: owner.storeId, p_hostname: hostname.toUpperCase() }
    )

    check(
      "an entitled owner can add a domain, normalised to lower case",
      !addError && added?.[0]?.hostname === hostname && Boolean(added?.[0]?.verification_token),
      { error: addError?.message, added }
    )

    customDomainId = added?.[0]?.domain_id ?? ""

    const { data: rows } = await admin
      .from("domains")
      .select("type, status, is_canonical, verification_token")
      .eq("id", customDomainId)
      .single()

    check(
      "the new domain starts PENDING and non-canonical",
      rows?.type === "CUSTOM" &&
        rows?.status === "PENDING" &&
        rows?.is_canonical === false &&
        rows?.verification_token !== null,
      rows
    )

    const { data: operations } = await admin
      .from("domain_operations")
      .select("kind, state")
      .eq("domain_id", customDomainId)

    check(
      "adding a domain records a deferred provisioning request",
      operations?.length === 1 &&
        operations[0].kind === "PROVISION" &&
        operations[0].state === "REQUESTED",
      operations
    )

    const { error: invalidError } = await owner.client.rpc("add_custom_domain", {
      target_store_id: owner.storeId,
      p_hostname: "not a domain",
    })

    check(
      "an invalid hostname is refused",
      invalidError?.code === "22023",
      invalidError?.code ?? invalidError?.message
    )

    const { error: platformError } = await owner.client.rpc("add_custom_domain", {
      target_store_id: owner.storeId,
      p_hostname: `stolen-${RUN_ID}.bikry.store`,
    })

    check(
      "a platform hostname cannot be claimed",
      platformError?.code === "22023",
      platformError?.code ?? platformError?.message
    )

    // The outsider is entitled too, so the refusal is about the hostname being
    // taken rather than about the plan.
    await grantCustomDomains(outsider.workspaceId)

    const { error: duplicateError } = await outsider.client.rpc(
      "add_custom_domain",
      { target_store_id: outsider.storeId, p_hostname: hostname }
    )

    check(
      "a hostname already claimed cannot be claimed again",
      duplicateError?.code === "22023" &&
        duplicateError.message.includes("already in use"),
      duplicateError?.code ?? duplicateError?.message
    )

    const { error: nonMemberError } = await outsider.client.rpc(
      "add_custom_domain",
      { target_store_id: owner.storeId, p_hostname: `other-${RUN_ID}.example.com` }
    )

    check(
      "a non-member cannot add a domain to somebody else's store",
      nonMemberError?.code === "42501",
      nonMemberError?.code ?? nonMemberError?.message
    )

    // A STAFF member is not enough: attaching a hostname is administrative.
    const staff = await createUser("staff")
    staffUserId = staff.userId

    await admin.from("workspace_memberships").insert({
      workspace_id: owner.workspaceId,
      user_id: staff.userId,
      role: "STAFF",
      status: "ACTIVE",
    })

    const { error: staffError } = await staff.client.rpc("add_custom_domain", {
      target_store_id: owner.storeId,
      p_hostname: `staff-${RUN_ID}.example.com`,
    })

    check(
      "a STAFF member cannot add a domain",
      staffError?.code === "42501",
      staffError?.code ?? staffError?.message
    )

    // -----------------------------------------------------------------------
    // Direct writes are closed
    // -----------------------------------------------------------------------

    const { error: directInsertError } = await owner.client.from("domains").insert({
      workspace_id: owner.workspaceId,
      store_id: owner.storeId,
      hostname: `direct-${RUN_ID}.example.com`,
      type: "CUSTOM",
      status: "ACTIVE",
      is_canonical: true,
    })

    check(
      "a merchant cannot insert a domain directly",
      Boolean(directInsertError),
      directInsertError?.code ?? directInsertError?.message
    )

    const { error: directUpdateError } = await owner.client
      .from("domains")
      .update({ status: "ACTIVE" })
      .eq("id", customDomainId)

    check(
      "a merchant cannot activate a domain directly",
      Boolean(directUpdateError),
      directUpdateError?.code ?? directUpdateError?.message
    )

    // -----------------------------------------------------------------------
    // Verification
    // -----------------------------------------------------------------------

    // Ownership is proved by a DNS lookup only the server can make, so no client
    // role may assert the outcome - not even an ADMIN of the owning workspace.
    // Otherwise a merchant could activate a hostname they never proved they own.
    const { error: clientVerifyError } = await owner.client.rpc(
      "record_custom_domain_check",
      { target_domain_id: customDomainId, p_verified: true, p_detail: null }
    )

    check(
      "a merchant cannot record a verification",
      Boolean(clientVerifyError),
      clientVerifyError?.code ?? clientVerifyError?.message
    )

    const { error: failedVerifyError } = await admin.rpc(
      "record_custom_domain_check",
      {
        target_domain_id: customDomainId,
        p_verified: false,
        p_detail: "No TXT record found",
      }
    )

    const { data: afterFailure } = await admin
      .from("domains")
      .select("status, last_error, verified_at")
      .eq("id", customDomainId)
      .single()

    check(
      "a failed check records FAILED with its reason",
      !failedVerifyError &&
        afterFailure?.status === "FAILED" &&
        afterFailure?.last_error === "No TXT record found" &&
        afterFailure?.verified_at === null,
      { error: failedVerifyError?.message, afterFailure }
    )

    const { error: verifyError } = await admin.rpc(
      "record_custom_domain_check",
      { target_domain_id: customDomainId, p_verified: true, p_detail: null }
    )

    const { data: activated } = await admin
      .from("domains")
      .select("status, verified_at, activated_at, last_error")
      .eq("id", customDomainId)
      .single()

    check(
      "a passing check activates the domain",
      !verifyError &&
        activated?.status === "ACTIVE" &&
        activated?.verified_at !== null &&
        activated?.activated_at !== null &&
        activated?.last_error === null,
      { error: verifyError?.message, activated }
    )

    // -----------------------------------------------------------------------
    // Provisioning (the Cloudflare step the worker fulfils)
    // -----------------------------------------------------------------------

    const { error: clientClaimError } = await owner.client.rpc(
      "claim_domain_operations",
      { p_limit: 5 }
    )

    check(
      "a merchant cannot claim domain operations",
      Boolean(clientClaimError),
      clientClaimError?.code ?? clientClaimError?.message
    )

    const { data: claimed } = await admin.rpc("claim_domain_operations", {
      p_limit: 5,
    })

    const operation = asOperations(claimed).find(
      (row) => row.domain_id === customDomainId
    )

    check(
      "the verified domain's provisioning request is claimable",
      operation?.kind === "PROVISION" &&
        operation?.hostname === hostname &&
        operation?.attempts === 1,
      operation
    )

    const { data: reclaimedWhileLeased } = await admin.rpc(
      "claim_domain_operations",
      { p_limit: 5 }
    )

    const leased = asOperations(reclaimedWhileLeased)

    check(
      "a claimed operation is not claimed again while its lease holds",
      leased.some((row) => row.operation_id === operation?.operation_id) === false,
      leased.map((row) => row.operation_id)
    )

    // The lesson the outbox taught: a worker that dies must not strand the
    // request, so an expired lease has to make it claimable again. The lease is
    // its own column - `updated_at` is maintained by the table's trigger on every
    // write, so using it would have made a lapsed lease unexpressable.
    await admin
      .from("domain_operations")
      .update({ next_attempt_at: new Date(Date.now() - 600_000).toISOString() })
      .eq("id", operation?.operation_id ?? "")

    const { data: reclaimed } = await admin.rpc("claim_domain_operations", {
      p_limit: 5,
    })

    const reclaimedOperations = asOperations(reclaimed)

    check(
      "an expired lease returns the operation",
      reclaimedOperations.some(
        (row) => row.operation_id === operation?.operation_id
      ),
      reclaimedOperations.map((row) => row.operation_id)
    )

    const { error: applyError } = await admin.rpc("apply_domain_provisioning", {
      target_domain_id: customDomainId,
      p_provider_reference: "cf-hostname-test",
      p_certificate_status: "ACTIVE",
    })

    const { data: provisioned } = await admin
      .from("domains")
      .select("provider_reference, certificate_status")
      .eq("id", customDomainId)
      .single()

    check(
      "the provider reference and certificate state are recorded",
      !applyError &&
        provisioned?.provider_reference === "cf-hostname-test" &&
        provisioned?.certificate_status === "ACTIVE",
      { error: applyError?.message, provisioned }
    )

    const { error: merchantApplyError } = await owner.client.rpc(
      "apply_domain_provisioning",
      {
        target_domain_id: customDomainId,
        p_provider_reference: "forged",
        p_certificate_status: "ACTIVE",
      }
    )

    check(
      "a merchant cannot record provisioning",
      Boolean(merchantApplyError),
      merchantApplyError?.code ?? merchantApplyError?.message
    )

    // Settled so the removal below is not left with a dangling worker request.
    await admin.rpc("settle_domain_operation", {
      p_operation_id: operation?.operation_id ?? "",
      p_state: "READY",
    })

    // -----------------------------------------------------------------------
    // Canonical
    // -----------------------------------------------------------------------

    const platformSubdomain = await admin
      .from("domains")
      .select("id, hostname")
      .eq("store_id", owner.storeId)
      .eq("type", "SUBDOMAIN")
      .single()

    check(
      "the platform subdomain starts canonical",
      (await canonicalHostname(owner.storeId)) === platformSubdomain.data?.hostname,
      platformSubdomain.data?.hostname
    )

    // A PENDING domain must not be able to take over.
    const { data: pending } = await owner.client.rpc("add_custom_domain", {
      target_store_id: owner.storeId,
      p_hostname: `pending-${RUN_ID}.example.com`,
    })

    const { error: pendingCanonicalError } = await owner.client.rpc(
      "set_canonical_domain",
      { target_domain_id: pending?.[0]?.domain_id }
    )

    check(
      "an unverified domain cannot become canonical",
      pendingCanonicalError?.code === "22023",
      pendingCanonicalError?.code ?? pendingCanonicalError?.message
    )

    const { error: canonicalError } = await owner.client.rpc(
      "set_canonical_domain",
      { target_domain_id: customDomainId }
    )

    check(
      "a verified domain can become canonical",
      !canonicalError && (await canonicalHostname(owner.storeId)) === hostname,
      { error: canonicalError?.message, canonical: await canonicalHostname(owner.storeId) }
    )

    const { data: canonicalCount } = await admin
      .from("domains")
      .select("id")
      .eq("store_id", owner.storeId)
      .eq("is_canonical", true)

    check(
      "exactly one hostname is canonical",
      (canonicalCount ?? []).length === 1,
      canonicalCount
    )

    // -----------------------------------------------------------------------
    // Removal returns canonicality to the platform subdomain
    // -----------------------------------------------------------------------

    const { error: noReasonError } = await owner.client.rpc(
      "remove_custom_domain",
      { target_domain_id: customDomainId, p_reason: "   " }
    )

    check(
      "removing a domain needs a reason",
      noReasonError?.code === "22023",
      noReasonError?.code ?? noReasonError?.message
    )

    const { error: removeError } = await owner.client.rpc("remove_custom_domain", {
      target_domain_id: customDomainId,
      p_reason: "moved to another provider",
    })

    const { data: removed } = await admin
      .from("domains")
      .select("status, is_canonical")
      .eq("id", customDomainId)
      .single()

    check(
      "removing marks the domain REMOVED and non-canonical",
      !removeError && removed?.status === "REMOVED" && removed?.is_canonical === false,
      { error: removeError?.message, removed }
    )

    check(
      "canonicality returns to the platform subdomain",
      (await canonicalHostname(owner.storeId)) === platformSubdomain.data?.hostname,
      await canonicalHostname(owner.storeId)
    )

    const { error: subdomainRemoveError } = await owner.client.rpc(
      "remove_custom_domain",
      { target_domain_id: platformSubdomain.data?.id, p_reason: "nope" }
    )

    check(
      "the platform subdomain cannot be removed",
      subdomainRemoveError?.code === "22023",
      subdomainRemoveError?.code ?? subdomainRemoveError?.message
    )

    // -----------------------------------------------------------------------
    // The deferred worker call is service-only
    // -----------------------------------------------------------------------

    const { error: settleError } = await owner.client.rpc("settle_domain_operation", {
      p_operation_id: "00000000-0000-0000-0000-000000000000",
      p_state: "READY",
    })

    check(
      "a merchant cannot settle a domain operation",
      Boolean(settleError),
      settleError?.code ?? settleError?.message
    )

    // -----------------------------------------------------------------------
    // Isolation
    // -----------------------------------------------------------------------

    const { data: outsiderRows } = await outsider.client
      .from("domains")
      .select("id")
      .eq("store_id", owner.storeId)

    check(
      "another workspace reads none of this store's hostnames",
      (outsiderRows ?? []).length === 0,
      outsiderRows
    )

    const { data: outsiderOperations } = await outsider.client
      .from("domain_operations")
      .select("id")
      .eq("workspace_id", owner.workspaceId)

    check(
      "another workspace reads none of this workspace's domain operations",
      (outsiderOperations ?? []).length === 0,
      outsiderOperations
    )
  } finally {
    for (const fixture of [owner, outsider]) {
      if (fixture) {
        const { data: workspaces } = await admin
          .from("workspaces")
          .select("id")
          .eq("created_by", fixture.userId)

        for (const workspace of workspaces ?? []) {
          await admin.from("workspaces").delete().eq("id", workspace.id)
        }

        await admin.auth.admin.deleteUser(fixture.userId)
      }
    }

    if (staffUserId) {
      await admin.auth.admin.deleteUser(staffUserId)
    }
  }

  console.log()
  finish("domain")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
