/**
 * Custom-domain lifecycle — Neon/PGlite port of tests/isolation/domains.ts.
 */
import {
  addMembership,
  attempt,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  expectCode,
  grantEntitlement,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

async function canonicalHostname(db: IsolationDb, storeId: string) {
  const row = await db.service(async (client) => {
    const result = await client.query(
      "select hostname from public.domains where store_id = $1 and is_canonical = true",
      [storeId]
    )
    return result.rows[0] as { hostname: string } | undefined
  })
  return row?.hostname ?? null
}

withIsolationDb(async (db) => {
  const ownerUser = await seedUser(db, {
    email: "domain-owner@example.com",
    fullName: "Owner Tester",
  })
  const outsiderUser = await seedUser(db, {
    email: "domain-outsider@example.com",
    fullName: "Outsider Tester",
  })
  const staffUser = await seedUser(db, {
    email: "domain-staff@example.com",
    fullName: "Staff Tester",
  })

  const ownerWorkspace = await createWorkspaceFor(db, {
    userId: ownerUser.id,
    name: "owner Workspace",
    slug: "domain-owner-workspace",
  })
  const ownerStore = await createStoreFor(db, {
    userId: ownerUser.id,
    workspaceId: ownerWorkspace.id,
    name: "owner Store",
    subdomain: "domain-owner",
  })
  const outsiderWorkspace = await createWorkspaceFor(db, {
    userId: outsiderUser.id,
    name: "outsider Workspace",
    slug: "domain-outsider-workspace",
  })
  const outsiderStore = await createStoreFor(db, {
    userId: outsiderUser.id,
    workspaceId: outsiderWorkspace.id,
    name: "outsider Store",
    subdomain: "domain-outsider",
  })

  const owner = { userId: ownerUser.id, workspaceId: ownerWorkspace.id, storeId: ownerStore.id }
  const outsider = {
    userId: outsiderUser.id,
    workspaceId: outsiderWorkspace.id,
    storeId: outsiderStore.id,
  }

  // -------------------------------------------------------------------------
  // The plan gate
  // -------------------------------------------------------------------------

  const noPlan = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query("select * from public.add_custom_domain($1, $2)", [
          owner.storeId,
          "shop-owner.example.com",
        ])
      }),
    "42501"
  )
  check("a plan without custom domains is refused", noPlan.ok, noPlan.error)

  await grantEntitlement(db, {
    workspaceId: owner.workspaceId,
    featureKey: "domains.custom",
    value: true,
    reason: "domain test grant",
  })

  // -------------------------------------------------------------------------
  // Adding
  // -------------------------------------------------------------------------

  const hostname = "shop-owner.example.com"
  const added = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.add_custom_domain($1, $2)",
        [owner.storeId, hostname.toUpperCase()]
      )
      return result.rows[0] as {
        domain_id: string
        hostname: string
        verification_token: string
      }
    })
  )
  check(
    "an entitled owner can add a domain, normalised to lower case",
    added.ok &&
      added.value.hostname === hostname &&
      Boolean(added.value.verification_token),
    added
  )
  if (!added.ok) return
  const customDomainId = added.value.domain_id

  const domainRow = await db.service(async (client) => {
    const result = await client.query(
      `select type::text as type, status::text as status, is_canonical, verification_token
       from public.domains where id = $1`,
      [customDomainId]
    )
    return result.rows[0] as {
      type: string
      status: string
      is_canonical: boolean
      verification_token: string | null
    }
  })
  check(
    "the new domain starts PENDING and non-canonical",
    domainRow.type === "CUSTOM" &&
      domainRow.status === "PENDING" &&
      domainRow.is_canonical === false &&
      domainRow.verification_token !== null,
    domainRow
  )

  const operations = await db.service(async (client) => {
    const result = await client.query(
      "select kind::text as kind, state::text as state from public.domain_operations where domain_id = $1",
      [customDomainId]
    )
    return result.rows as { kind: string; state: string }[]
  })
  check(
    "adding a domain records a deferred provisioning request",
    operations.length === 1 &&
      operations[0]?.kind === "PROVISION" &&
      operations[0]?.state === "REQUESTED",
    operations
  )

  const invalid = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query("select * from public.add_custom_domain($1, $2)", [
          owner.storeId,
          "not a domain",
        ])
      }),
    "22023"
  )
  check("an invalid hostname is refused", invalid.ok, invalid.error)

  const platformHostname = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query("select * from public.add_custom_domain($1, $2)", [
          owner.storeId,
          "stolen-domain.bikry.store",
        ])
      }),
    "22023"
  )
  check(
    "a platform hostname cannot be claimed",
    platformHostname.ok,
    platformHostname.error
  )

  await grantEntitlement(db, {
    workspaceId: outsider.workspaceId,
    featureKey: "domains.custom",
    value: true,
    reason: "domain test grant",
  })

  const duplicate = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select * from public.add_custom_domain($1, $2)", [
          outsider.storeId,
          hostname,
        ])
      }),
    "22023"
  )
  check(
    "a hostname already claimed cannot be claimed again",
    duplicate.ok && (duplicate.error?.message ?? "").includes("already in use"),
    duplicate.error
  )

  const nonMember = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select * from public.add_custom_domain($1, $2)", [
          owner.storeId,
          "other-domain.example.com",
        ])
      }),
    "42501"
  )
  check(
    "a non-member cannot add a domain to somebody else's store",
    nonMember.ok,
    nonMember.error
  )

  await addMembership(db, {
    workspaceId: owner.workspaceId,
    userId: staffUser.id,
    role: "STAFF",
  })
  const staffAdd = await expectCode(
    () =>
      db.user(staffUser.id, owner.workspaceId, async (client) => {
        await client.query("select * from public.add_custom_domain($1, $2)", [
          owner.storeId,
          "staff-domain.example.com",
        ])
      }),
    "42501"
  )
  check(
    "a STAFF member cannot add a domain",
    staffAdd.ok,
    staffAdd.error
  )

  // -------------------------------------------------------------------------
  // Direct writes are closed
  // -------------------------------------------------------------------------

  const directInsert = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      await client.query(
        `insert into public.domains
           (workspace_id, store_id, hostname, type, status, is_canonical)
         values ($1, $2, 'direct-domain.example.com', 'CUSTOM', 'ACTIVE', true)`,
        [owner.workspaceId, owner.storeId]
      )
    })
  )
  check(
    "a merchant cannot insert a domain directly",
    !directInsert.ok,
    directInsert
  )

  const directUpdate = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      const result = await client.query(
        "update public.domains set status = 'ACTIVE' where id = $1",
        [customDomainId]
      )
      return result.rowCount
    })
  )
  const domainStatusAfterUpdate = await db.scalar<string>(
    "select status::text from public.domains where id = $1",
    [customDomainId]
  )
  check(
    "a merchant cannot activate a domain directly",
    (!directUpdate.ok || directUpdate.value === 0) &&
      domainStatusAfterUpdate === "PENDING",
    { directUpdate, domainStatusAfterUpdate }
  )

  // -------------------------------------------------------------------------
  // Verification
  // -------------------------------------------------------------------------

  const clientVerify = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query(
          "select public.record_custom_domain_check($1, true, null)",
          [customDomainId]
        )
      }),
    "42501"
  )
  check(
    "a merchant cannot record a verification",
    clientVerify.ok,
    clientVerify.error
  )

  const failedVerify = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "select public.record_custom_domain_check($1, false, $2)",
        [customDomainId, "No TXT record found"]
      )
    })
  )
  const afterFailure = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, last_error, verified_at
       from public.domains where id = $1`,
      [customDomainId]
    )
    return result.rows[0] as {
      status: string
      last_error: string | null
      verified_at: unknown
    }
  })
  check(
    "a failed check records FAILED with its reason",
    failedVerify.ok &&
      afterFailure.status === "FAILED" &&
      afterFailure.last_error === "No TXT record found" &&
      afterFailure.verified_at === null,
    { failedVerify, afterFailure }
  )

  const verify = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "select public.record_custom_domain_check($1, true, null)",
        [customDomainId]
      )
    })
  )
  const activated = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, verified_at, activated_at, last_error
       from public.domains where id = $1`,
      [customDomainId]
    )
    return result.rows[0] as {
      status: string
      verified_at: unknown
      activated_at: unknown
      last_error: string | null
    }
  })
  check(
    "a passing check activates the domain",
    verify.ok &&
      activated.status === "ACTIVE" &&
      activated.verified_at !== null &&
      activated.activated_at !== null &&
      activated.last_error === null,
    { verify, activated }
  )

  // -------------------------------------------------------------------------
  // Provisioning
  // -------------------------------------------------------------------------

  const clientClaim = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query("select * from public.claim_domain_operations(5)")
      }),
    "42501"
  )
  check(
    "a merchant cannot claim domain operations",
    clientClaim.ok,
    clientClaim.error
  )

  const claimed = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.claim_domain_operations(5)"
      )
      return result.rows as {
        operation_id: string
        domain_id: string
        kind: string
        attempts: number
        hostname: string
      }[]
    })
  )
  if (!claimed.ok) throw new Error("claim failed")
  const operation = claimed.value.find(
    (row) => row.domain_id === customDomainId
  )
  check(
    "the verified domain's provisioning request is claimable",
    operation?.kind === "PROVISION" &&
      operation?.hostname === hostname &&
      operation?.attempts === 1,
    operation
  )

  const leakedWhileLeased = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.claim_domain_operations(5)"
    )
    return result.rows as { operation_id: string }[]
  })
  check(
    "a claimed operation is not claimed again while its lease holds",
    leakedWhileLeased.some(
      (row) => row.operation_id === operation?.operation_id
    ) === false,
    leakedWhileLeased.map((row) => row.operation_id)
  )

  await db.service(async (client) => {
    await client.query(
      "update public.domain_operations set next_attempt_at = now() - interval '10 minutes' where id = $1",
      [operation?.operation_id ?? ""]
    )
  })
  const reclaimed = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.claim_domain_operations(5)"
    )
    return result.rows as { operation_id: string }[]
  })
  check(
    "an expired lease returns the operation",
    reclaimed.some((row) => row.operation_id === operation?.operation_id),
    reclaimed.map((row) => row.operation_id)
  )

  const apply = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "select public.apply_domain_provisioning($1, $2, $3)",
        [customDomainId, "cf-hostname-test", "ACTIVE"]
      )
    })
  )
  const provisioned = await db.service(async (client) => {
    const result = await client.query(
      "select provider_reference, certificate_status from public.domains where id = $1",
      [customDomainId]
    )
    return result.rows[0] as {
      provider_reference: string | null
      certificate_status: string | null
    }
  })
  check(
    "the provider reference and certificate state are recorded",
    apply.ok &&
      provisioned.provider_reference === "cf-hostname-test" &&
      provisioned.certificate_status === "ACTIVE",
    { apply, provisioned }
  )

  const merchantApply = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query(
          "select public.apply_domain_provisioning($1, 'forged', 'ACTIVE')",
          [customDomainId]
        )
      }),
    "42501"
  )
  check(
    "a merchant cannot record provisioning",
    merchantApply.ok,
    merchantApply.error
  )

  await db.service(async (client) => {
    await client.query(
      "select public.settle_domain_operation($1, 'READY')",
      [operation?.operation_id ?? ""]
    )
  })

  // -------------------------------------------------------------------------
  // Canonical
  // -------------------------------------------------------------------------

  const platformSubdomain = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, hostname from public.domains
       where store_id = $1 and type = 'SUBDOMAIN'`,
      [owner.storeId]
    )
    return result.rows[0] as { id: string; hostname: string }
  })
  check(
    "the platform subdomain starts canonical",
    (await canonicalHostname(db, owner.storeId)) === platformSubdomain.hostname,
    platformSubdomain.hostname
  )

  const pending = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.add_custom_domain($1, $2)",
        [owner.storeId, "pending-domain.example.com"]
      )
      return result.rows[0] as { domain_id: string }
    })
  )
  if (!pending.ok) throw new Error("pending domain failed")

  const pendingCanonical = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query("select public.set_canonical_domain($1)", [
          pending.value.domain_id,
        ])
      }),
    "22023"
  )
  check(
    "an unverified domain cannot become canonical",
    pendingCanonical.ok,
    pendingCanonical.error
  )

  const canonical = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      await client.query("select public.set_canonical_domain($1)", [
        customDomainId,
      ])
    })
  )
  check(
    "a verified domain can become canonical",
    canonical.ok && (await canonicalHostname(db, owner.storeId)) === hostname,
    { canonical, canonicalHostname: await canonicalHostname(db, owner.storeId) }
  )

  const canonicalCount = await db.service(async (client) => {
    const result = await client.query(
      "select id from public.domains where store_id = $1 and is_canonical = true",
      [owner.storeId]
    )
    return result.rows.length
  })
  check("exactly one hostname is canonical", canonicalCount === 1, canonicalCount)

  // -------------------------------------------------------------------------
  // Removal returns canonicality to the platform subdomain
  // -------------------------------------------------------------------------

  const noReason = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query("select public.remove_custom_domain($1, $2)", [
          customDomainId,
          "   ",
        ])
      }),
    "22023"
  )
  check("removing a domain needs a reason", noReason.ok, noReason.error)

  const removedAttempt = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      await client.query("select public.remove_custom_domain($1, $2)", [
        customDomainId,
        "moved to another provider",
      ])
    })
  )
  const removed = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, is_canonical from public.domains where id = $1",
      [customDomainId]
    )
    return result.rows[0] as { status: string; is_canonical: boolean }
  })
  check(
    "removing marks the domain REMOVED and non-canonical",
    removedAttempt.ok &&
      removed.status === "REMOVED" &&
      removed.is_canonical === false,
    { removedAttempt, removed }
  )
  check(
    "canonicality returns to the platform subdomain",
    (await canonicalHostname(db, owner.storeId)) === platformSubdomain.hostname,
    await canonicalHostname(db, owner.storeId)
  )

  const subdomainRemove = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query("select public.remove_custom_domain($1, $2)", [
          platformSubdomain.id,
          "nope",
        ])
      }),
    "22023"
  )
  check(
    "the platform subdomain cannot be removed",
    subdomainRemove.ok,
    subdomainRemove.error
  )

  // -------------------------------------------------------------------------
  // The deferred worker call is service-only
  // -------------------------------------------------------------------------

  const merchantSettle = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query(
          "select public.settle_domain_operation($1, 'READY')",
          [operation?.operation_id ?? ""]
        )
      }),
    "42501"
  )
  check(
    "a merchant cannot settle a domain operation",
    merchantSettle.ok,
    merchantSettle.error
  )

  // -------------------------------------------------------------------------
  // Isolation
  // -------------------------------------------------------------------------

  const outsiderRows = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select id from public.domains where store_id = $1",
        [owner.storeId]
      )
      return result.rows
    }
  )
  check(
    "another workspace reads none of this store's hostnames",
    outsiderRows.length === 0,
    outsiderRows
  )

  const outsiderOperations = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select id from public.domain_operations where workspace_id = $1",
        [owner.workspaceId]
      )
      return result.rows
    }
  )
  check(
    "another workspace reads none of this workspace's domain operations",
    outsiderOperations.length === 0,
    outsiderOperations
  )

  finish("domains")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
