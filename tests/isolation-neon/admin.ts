/**
 * Platform operator surface — Neon/PGlite port of tests/isolation/admin.ts.
 *
 * The catalogue prices use BDT (the Phase C1 Bangladesh-only currency rule);
 * the behavioural assertions — new plan version, limits propagating, audit
 * append-only, operator-only guards — are unchanged.
 */
import { PLATFORM_DOMAIN } from "../../lib/stores/schema.ts"
import {
  attempt,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  expectCode,
  grantPlatformAdmin,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

type Fixture = {
  userId: string
  email: string
  workspaceId: string
  storeId: string
  subdomain: string
}

async function createFixture(
  db: IsolationDb,
  name: string,
  platformAdmin = false
): Promise<Fixture> {
  const user = await seedUser(db, {
    email: `admin-${name}@example.com`,
    fullName: `${name} Tester`,
    isPlatformAdmin: platformAdmin,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Workspace`,
    slug: `${name}-admin-workspace`,
  })
  const subdomain = `${name}-admin`
  const store = await createStoreFor(db, {
    userId: user.id,
    workspaceId: workspace.id,
    name: `${name} Store`,
    subdomain,
    currency: "BDT",
  })
  return {
    userId: user.id,
    email: user.email,
    workspaceId: workspace.id,
    storeId: store.id,
    subdomain,
  }
}

async function resolveStorefront(db: IsolationDb, subdomain: string) {
  return db.publicActor(async (client) => {
    const result = await client.query(
      "select * from public.resolve_storefront($1)",
      [`${subdomain}.${PLATFORM_DOMAIN}`]
    )
    return result.rows
  })
}

const operatorRpc = <T>(
  db: IsolationDb,
  userId: string,
  sql: string,
  params: unknown[],
  map: (row: Record<string, unknown>) => T
) =>
  db.user(userId, undefined, async (client) => {
    const result = await client.query(sql, params)
    return map(result.rows[0] as Record<string, unknown>)
  })

withIsolationDb(async (db) => {
  const operator = await createFixture(db, "operator")
  const outsider = await createFixture(db, "outsider")
  const secondOperator = await createFixture(db, "operator2")

  const freePlanId = await db.scalar<string>(
    "select id::text from public.plans where key = 'FREE'"
  )
  const seededVersionId = await db.scalar<string>(
    `select id::text from public.plan_versions
     where plan_id = $1 order by version desc limit 1`,
    [freePlanId]
  )

  // -------------------------------------------------------------------------
  // Before the grant
  // -------------------------------------------------------------------------

  const isAdminBefore = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.is_platform_admin() as value"
      )
      return (result.rows[0] as { value: boolean }).value
    }
  )
  check(
    "a normal account is not a platform admin",
    isAdminBefore === false,
    isAdminBefore
  )

  const visibleAdmins = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select user_id from public.platform_admins"
      )
      return result.rows
    }
  )
  check(
    "a normal account cannot see who the operators are",
    visibleAdmins.length === 0,
    visibleAdmins
  )

  const unauthorisedSave = await expectCode(
    () =>
      operatorRpc(
        db,
        outsider.userId,
        "select public.admin_save_plan($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)",
        [
          freePlanId,
          "Hijacked",
          "",
          10,
          JSON.stringify([{ currency: "BDT", interval: "MONTHLY", amountMinor: 0 }]),
          JSON.stringify({ "stores.max": 99 }),
          true,
        ],
        (row) => row
      ),
    "42501"
  )
  check(
    "a normal account cannot edit a plan",
    unauthorisedSave.ok,
    unauthorisedSave.error
  )

  const unauthorisedCount = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select public.count_withheld_orders()")
      }),
    "42501"
  )
  check(
    "a normal account cannot read platform-wide figures",
    unauthorisedCount.ok,
    unauthorisedCount.error
  )

  // -------------------------------------------------------------------------
  // After the grant
  // -------------------------------------------------------------------------

  await grantPlatformAdmin(db, operator.userId, operator.email, "test")
  await grantPlatformAdmin(
    db,
    secondOperator.userId,
    secondOperator.email,
    "test"
  )

  const nowAdmin = await db.user(operator.userId, undefined, async (client) => {
    const result = await client.query(
      "select public.is_platform_admin() as value"
    )
    return (result.rows[0] as { value: boolean }).value
  })
  check("the grant takes effect immediately", nowAdmin === true, nowAdmin)

  const versionBefore = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id, version from public.plan_versions where plan_id = $1 order by version desc limit 1",
      [freePlanId]
    )
    return result.rows[0] as { id: string; version: number }
  })

  const savePlan = await attempt(() =>
    operatorRpc(
      db,
      operator.userId,
      "select public.admin_save_plan($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7) as id",
      [
        freePlanId,
        "Free",
        "Launched from the test suite.",
        10,
        JSON.stringify([{ currency: "BDT", interval: "MONTHLY", amountMinor: 500 }]),
        JSON.stringify({ "stores.max": 2, "orders.monthly": 7 }),
        true,
      ],
      (row) => row.id as string
    )
  )
  check(
    "an operator can save a plan",
    savePlan.ok && typeof savePlan.value === "string",
    savePlan
  )
  if (!savePlan.ok) return
  const newVersionId = savePlan.value

  const versionAfter = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id, version, lifecycle::text as lifecycle from public.plan_versions where plan_id = $1 order by version desc limit 1",
      [freePlanId]
    )
    return result.rows[0] as {
      id: string
      version: number
      lifecycle: string
    }
  })
  check(
    "saving publishes a new version rather than editing the old one",
    versionAfter.id === newVersionId &&
      versionAfter.version === versionBefore.version + 1 &&
      versionAfter.lifecycle === "PUBLISHED",
    { before: versionBefore.version, after: versionAfter.version }
  )

  const keptVersion = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id, lifecycle::text as lifecycle from public.plan_versions where id = $1",
      [versionBefore.id]
    )
    return result.rows[0] as { id: string; lifecycle: string }
  })
  check(
    "the previous version is kept and never retired",
    keptVersion.lifecycle === "PUBLISHED",
    keptVersion
  )

  const newPrice = await db.service(async (client) => {
    const result = await client.query(
      "select amount_minor, currency from public.plan_prices where plan_version_id = $1 and interval = 'MONTHLY'",
      [newVersionId]
    )
    return result.rows[0] as { amount_minor: number; currency: string } | undefined
  })
  check(
    "the price is written to the new version",
    newPrice?.amount_minor === 500 && newPrice.currency === "BDT",
    newPrice
  )

  const newEntitlement = await db.service(async (client) => {
    const result = await client.query(
      "select value from public.plan_entitlements where plan_version_id = $1 and feature_key = 'orders.monthly'",
      [newVersionId]
    )
    return result.rows[0] as { value: unknown } | undefined
  })
  check(
    "the limit is written to the new version",
    Number(newEntitlement?.value) === 7,
    newEntitlement
  )

  const refreshedLimit = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select hard_limit::text as hard_limit from public.get_usage($1, 'stores.max')",
        [outsider.workspaceId]
      )
      return result.rows[0] as { hard_limit: string } | undefined
    }
  )
  check(
    "a plan change reaches an existing workspace's limit",
    Number(refreshedLimit?.hard_limit) === 2,
    refreshedLimit
  )

  const movedSubscription = await db.service(async (client) => {
    const result = await client.query(
      "select plan_version_id::text as plan_version_id from public.subscriptions where workspace_id = $1",
      [outsider.workspaceId]
    )
    return result.rows[0] as { plan_version_id: string }
  })
  check(
    "existing workspaces are moved onto the new version",
    movedSubscription.plan_version_id === newVersionId,
    movedSubscription
  )

  // -------------------------------------------------------------------------
  // The audit trail
  // -------------------------------------------------------------------------

  const audit = await db.service(async (client) => {
    const result = await client.query(
      `select action, actor_id::text as actor_id, target_id, details
       from public.platform_audit_log
       where action = 'plan.saved'
       order by created_at desc limit 1`
    )
    return result.rows[0] as {
      actor_id: string
      target_id: string
      details: { version?: number }
    } | undefined
  })
  check(
    "the change is recorded with who did it and what changed",
    audit?.actor_id === operator.userId &&
      audit?.target_id === freePlanId &&
      audit?.details?.version === versionAfter.version,
    audit
  )

  const updateAudit = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "update public.platform_audit_log set action = 'tampered' where action = 'plan.saved'"
      )
    })
  )
  check(
    "the audit log cannot be edited",
    !updateAudit.ok,
    updateAudit
  )

  const deleteAudit = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "delete from public.platform_audit_log where action = 'plan.saved'"
      )
    })
  )
  check(
    "the audit log cannot be deleted",
    !deleteAudit.ok,
    deleteAudit
  )

  // -------------------------------------------------------------------------
  // Revoking
  // -------------------------------------------------------------------------

  await db.service(async (client) => {
    await client.query(
      "update public.platform_admins set revoked_at = now() where user_id = $1",
      [operator.userId]
    )
  })
  const afterRevoke = await db.user(operator.userId, undefined, async (client) => {
    const result = await client.query(
      "select public.is_platform_admin() as value"
    )
    return (result.rows[0] as { value: boolean }).value
  })
  check("a revoked operator is no longer one", afterRevoke === false, afterRevoke)

  const revokedSave = await expectCode(
    () =>
      operatorRpc(
        db,
        operator.userId,
        "select public.admin_save_plan($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)",
        [
          freePlanId,
          "Free again",
          "",
          10,
          JSON.stringify([{ currency: "BDT", interval: "MONTHLY", amountMinor: 0 }]),
          JSON.stringify({ "stores.max": 1 }),
          true,
        ],
        (row) => row
      ),
    "42501"
  )
  check(
    "a revoked operator cannot edit a plan",
    revokedSave.ok,
    revokedSave.error
  )

  await db.service(async (client) => {
    await client.query(
      "update public.platform_admins set revoked_at = null where user_id = $1",
      [operator.userId]
    )
  })

  const badPrice = await expectCode(
    () =>
      operatorRpc(
        db,
        operator.userId,
        "select public.admin_save_plan($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)",
        [
          freePlanId,
          "Free",
          "",
          10,
          JSON.stringify([{ currency: "BDT", interval: "MONTHLY", amountMinor: -100 }]),
          JSON.stringify({ "stores.max": 1 }),
          true,
        ],
        (row) => row
      ),
    "22023"
  )
  check("a negative price is refused", badPrice.ok, badPrice.error)

  const noPrice = await expectCode(
    () =>
      operatorRpc(
        db,
        operator.userId,
        "select public.admin_save_plan($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)",
        [
          freePlanId,
          "Free",
          "",
          10,
          JSON.stringify([]),
          JSON.stringify({ "stores.max": 1 }),
          true,
        ],
        (row) => row
      ),
    "22023"
  )
  check("a plan with no price is refused", noPrice.ok, noPrice.error)

  // -------------------------------------------------------------------------
  // Putting the subscription back and publishing a live storefront
  // -------------------------------------------------------------------------

  await db.service(async (client) => {
    await client.query(
      "update public.subscriptions set plan_version_id = $1 where workspace_id = $2",
      [seededVersionId, outsider.workspaceId]
    )
  })
  const restoredSubscription = await db.service(async (client) => {
    const result = await client.query(
      "select plan_version_id::text as plan_version_id from public.subscriptions where workspace_id = $1",
      [outsider.workspaceId]
    )
    return result.rows[0] as { plan_version_id: string }
  })
  check(
    "the FREE plan subscription is back on the seeded version",
    restoredSubscription.plan_version_id === seededVersionId,
    restoredSubscription
  )

  const savedRevision = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.save_page_draft($1, $2, $3::jsonb, 0, 1) as revision",
        [
          outsider.workspaceId,
          outsider.storeId,
          JSON.stringify({
            schemaVersion: 1,
            sections: [
              {
                instanceId: "sec_admin",
                component: "hero",
                variant: "split",
                version: 1,
                props: {},
              },
            ],
          }),
        ]
      )
      return (result.rows[0] as { revision: number }).revision
    }
  )
  const publish = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      await client.query("select public.publish_page($1, $2, $3)", [
        outsider.workspaceId,
        outsider.storeId,
        savedRevision,
      ])
    })
  )
  const liveBefore = await resolveStorefront(db, outsider.subdomain)
  check(
    "the fixture store is live before any suspension",
    publish.ok && liveBefore.length === 1,
    { publish, live: liveBefore.length }
  )

  // -------------------------------------------------------------------------
  // Suspending a workspace
  // -------------------------------------------------------------------------

  const memberSuspend = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select public.admin_suspend_workspace($1, $2)", [
          outsider.workspaceId,
          "not mine to do",
        ])
      }),
    "42501"
  )
  check(
    "a member cannot suspend their own workspace",
    memberSuspend.ok,
    memberSuspend.error
  )

  const directStatusWrite = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "update public.workspaces set status = 'SUSPENDED' where id = $1",
        [outsider.workspaceId]
      )
      return result.rowCount
    })
  )
  check(
    "a member cannot write workspaces.status directly",
    !directStatusWrite.ok || directStatusWrite.value === 0,
    directStatusWrite
  )

  const suspend = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_suspend_workspace($1, $2)", [
        outsider.workspaceId,
        "chargeback investigation",
      ])
    })
  )
  check("an operator can suspend a workspace", suspend.ok, suspend)

  const suspendedRow = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, suspended_reason, suspended_at
       from public.workspaces where id = $1`,
      [outsider.workspaceId]
    )
    return result.rows[0] as {
      status: string
      suspended_reason: string | null
      suspended_at: unknown
    }
  })
  check(
    "the suspension is recorded with its reason",
    suspendedRow.status === "SUSPENDED" &&
      suspendedRow.suspended_reason === "chargeback investigation" &&
      suspendedRow.suspended_at !== null,
    suspendedRow
  )

  const membershipWhileSuspended = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select workspace_id from public.workspace_memberships where workspace_id = $1",
        [outsider.workspaceId]
      )
      return result.rows
    })
  )
  const workspaceWhileSuspended = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select id from public.workspaces where id = $1",
        [outsider.workspaceId]
      )
      return result.rows
    })
  )
  check(
    "a suspended workspace is invisible to its own members",
    membershipWhileSuspended.ok &&
      membershipWhileSuspended.value.length === 0 &&
      workspaceWhileSuspended.ok &&
      workspaceWhileSuspended.value.length === 0,
    { membershipWhileSuspended, workspaceWhileSuspended }
  )

  const accessState = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select * from public.workspace_access_state($1)",
        [`${"outsider"}-admin-workspace`]
      )
      return result.rows[0] as
        | { status: string; suspended_reason: string | null }
        | undefined
    }
  )
  check(
    "but its members are told why",
    accessState?.status === "SUSPENDED" &&
      accessState.suspended_reason === "chargeback investigation",
    accessState
  )

  const suspendedList = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select * from public.workspace_suspensions()"
      )
      return result.rows as { slug: string; suspended_reason: string | null }[]
    }
  )
  const strangersList = await db.user(
    operator.userId,
    undefined,
    async (client) => {
      const result = await client.query(
        "select * from public.workspace_suspensions()"
      )
      return result.rows
    }
  )
  check(
    "a suspended workspace is listed for its members and nobody else",
    suspendedList.length === 1 &&
      suspendedList[0]?.slug === "outsider-admin-workspace" &&
      suspendedList[0]?.suspended_reason === "chargeback investigation" &&
      strangersList.length === 0,
    { suspendedList, strangersList }
  )

  const liveWhileSuspended = await resolveStorefront(db, outsider.subdomain)
  check(
    "a suspended workspace's storefront is closed",
    liveWhileSuspended.length === 0,
    liveWhileSuspended
  )

  const reactivate = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_reactivate_workspace($1, $2)", [
        outsider.workspaceId,
        "chargeback resolved",
      ])
    })
  )
  const reactivatedMembership = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select workspace_id from public.workspace_memberships where workspace_id = $1",
        [outsider.workspaceId]
      )
      return result.rows
    }
  )
  const liveAfterReactivate = await resolveStorefront(db, outsider.subdomain)
  check(
    "reactivating restores the workspace and its storefront",
    reactivate.ok &&
      reactivatedMembership.length === 1 &&
      liveAfterReactivate.length === 1,
    { reactivate, reactivatedMembership, live: liveAfterReactivate.length }
  )

  const clearedRow = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, suspended_reason, suspended_at
       from public.workspaces where id = $1`,
      [outsider.workspaceId]
    )
    return result.rows[0] as {
      status: string
      suspended_reason: string | null
      suspended_at: unknown
    }
  })
  check(
    "reactivating clears the reason as well as the status",
    clearedRow.status === "ACTIVE" &&
      clearedRow.suspended_reason === null &&
      clearedRow.suspended_at === null,
    clearedRow
  )

  // -------------------------------------------------------------------------
  // Suspending a store
  // -------------------------------------------------------------------------

  const suspendStore = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_suspend_store($1, $2)", [
        outsider.storeId,
        "counterfeit product",
      ])
    })
  )
  const liveWithStoreSuspended = await resolveStorefront(db, outsider.subdomain)
  check(
    "an operator can suspend a store, and its storefront closes",
    suspendStore.ok && liveWithStoreSuspended.length === 0,
    { suspendStore, live: liveWithStoreSuspended.length }
  )

  const directStoreFlip = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      await client.query(
        "update public.stores set status = 'PUBLISHED' where id = $1",
        [outsider.storeId]
      )
    })
  )
  const storeAfterFlip = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.stores where id = $1",
      [outsider.storeId]
    )
    return result.rows[0] as { status: string }
  })
  check(
    "a merchant cannot lift a store suspension",
    !directStoreFlip.ok && storeAfterFlip.status === "SUSPENDED",
    { directStoreFlip, status: storeAfterFlip.status }
  )

  const revisionTwo = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.save_page_draft($1, $2, $3::jsonb, $4, 1) as revision",
        [
          outsider.workspaceId,
          outsider.storeId,
          JSON.stringify({
            schemaVersion: 1,
            sections: [
              {
                instanceId: "sec_admin",
                component: "hero",
                variant: "split",
                version: 1,
                props: { heading: "Changed" },
              },
            ],
          }),
          savedRevision,
        ]
      )
      return (result.rows[0] as { revision: number }).revision
    }
  )
  await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      await client.query("select public.publish_page($1, $2, $3)", [
        outsider.workspaceId,
        outsider.storeId,
        revisionTwo,
      ])
    })
  )
  const storeAfterPublish = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.stores where id = $1",
      [outsider.storeId]
    )
    return result.rows[0] as { status: string }
  })
  check(
    "publishing does not lift a store suspension",
    storeAfterPublish.status === "SUSPENDED",
    storeAfterPublish
  )

  const reactivateStore = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_reactivate_store($1, $2)", [
        outsider.storeId,
        "listing removed",
      ])
    })
  )
  const storeAfterReactivate = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.stores where id = $1",
      [outsider.storeId]
    )
    return result.rows[0] as { status: string }
  })
  const liveAfterStoreReactivate = await resolveStorefront(db, outsider.subdomain)
  check(
    "reactivating a store puts it back on the air",
    reactivateStore.ok &&
      storeAfterReactivate.status === "PUBLISHED" &&
      liveAfterStoreReactivate.length === 1,
    {
      reactivateStore,
      status: storeAfterReactivate.status,
      live: liveAfterStoreReactivate.length,
    }
  )

  // -------------------------------------------------------------------------
  // Suspending an account
  // -------------------------------------------------------------------------

  const suspendProfile = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_suspend_profile($1, $2)", [
        outsider.userId,
        "abusive behaviour",
      ])
    })
  )
  const membershipsWhileSuspended = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select workspace_id from public.workspace_memberships"
      )
      return result.rows
    })
  )
  check(
    "a suspended account loses every workspace",
    suspendProfile.ok &&
      membershipsWhileSuspended.ok &&
      membershipsWhileSuspended.value.length === 0,
    { suspendProfile, membershipsWhileSuspended }
  )

  const reactivateProfile = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_reactivate_profile($1, $2)", [
        outsider.userId,
        "appeal upheld",
      ])
    })
  )
  const membershipsAfterReactivate = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select workspace_id from public.workspace_memberships"
      )
      return result.rows
    })
  )
  check(
    "reactivating an account restores it",
    reactivateProfile.ok &&
      membershipsAfterReactivate.ok &&
      membershipsAfterReactivate.value.length === 1,
    { reactivateProfile, membershipsAfterReactivate }
  )

  const suspendOperator = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_suspend_profile($1, $2)", [
        secondOperator.userId,
        "under review",
      ])
    })
  )
  const suspendedOperatorIsAdmin = await db.user(
    secondOperator.userId,
    undefined,
    async (client) => {
      const result = await client.query(
        "select public.is_platform_admin() as value"
      )
      return (result.rows[0] as { value: boolean }).value
    }
  )
  const selfRestore = await expectCode(
    () =>
      db.user(secondOperator.userId, undefined, async (client) => {
        await client.query("select public.admin_reactivate_profile($1, $2)", [
          secondOperator.userId,
          "let me back in",
        ])
      }),
    "42501"
  )
  check(
    "a suspended operator is not an operator, and cannot undo it",
    suspendOperator.ok &&
      suspendedOperatorIsAdmin === false &&
      selfRestore.ok,
    { suspendOperator, suspendedOperatorIsAdmin, selfRestore }
  )

  const restoreOperator = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_reactivate_profile($1, $2)", [
        secondOperator.userId,
        "review complete",
      ])
    })
  )
  check(
    "another operator can restore them",
    restoreOperator.ok,
    restoreOperator
  )

  // -------------------------------------------------------------------------
  // Feature grants
  // -------------------------------------------------------------------------

  const grantFeature = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      const result = await client.query(
        "select public.admin_grant_feature($1, $2, $3::jsonb, $4, null) as id",
        [outsider.workspaceId, "analytics.basic", JSON.stringify(true), "support gesture"]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  const entitlementWhileGranted = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select * from public.get_entitlement($1, $2)",
        [outsider.workspaceId, "analytics.basic"]
      )
      return result.rows[0] as {
        granted: boolean
        source: string
        value: boolean
      }
    }
  )
  check(
    "a grant overrides the plan",
    grantFeature.ok &&
      typeof grantFeature.value === "string" &&
      entitlementWhileGranted.granted === true &&
      entitlementWhileGranted.source === "GRANT" &&
      entitlementWhileGranted.value === true,
    { grantFeature, entitlementWhileGranted }
  )

  const revokeFeature = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_revoke_feature($1, $2, $3)", [
        outsider.workspaceId,
        "analytics.basic",
        "gesture over",
      ])
    })
  )
  const entitlementAfterRevoke = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select * from public.get_entitlement($1, $2)",
        [outsider.workspaceId, "analytics.basic"]
      )
      return result.rows[0] as {
        granted: boolean
        source: string
        value: boolean
      }
    }
  )
  check(
    "revoking a grant falls back to the plan",
    revokeFeature.ok &&
      entitlementAfterRevoke.source === "PLAN" &&
      entitlementAfterRevoke.value === false,
    { revokeFeature, entitlementAfterRevoke }
  )

  const wrongType = await expectCode(
    () =>
      db.user(operator.userId, undefined, async (client) => {
        await client.query(
          "select public.admin_grant_feature($1, $2, $3::jsonb, $4, null)",
          [outsider.workspaceId, "analytics.basic", JSON.stringify(5), "wrong type"]
        )
      }),
    "22023"
  )
  const noReason = await expectCode(
    () =>
      db.user(operator.userId, undefined, async (client) => {
        await client.query(
          "select public.admin_grant_feature($1, $2, $3::jsonb, $4, null)",
          [outsider.workspaceId, "analytics.basic", JSON.stringify(true), "   "]
        )
      }),
    "22023"
  )
  const unknownFeature = await expectCode(
    () =>
      db.user(operator.userId, undefined, async (client) => {
        await client.query(
          "select public.admin_grant_feature($1, $2, $3::jsonb, $4, null)",
          [outsider.workspaceId, "nope.nope", JSON.stringify(true), "unknown feature"]
        )
      }),
    "22023"
  )
  check(
    "a grant must match the feature's type, exist, and carry a reason",
    wrongType.ok && noReason.ok && unknownFeature.ok,
    { wrongType, noReason, unknownFeature }
  )

  const unlimitedGrant = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query(
        "select public.admin_grant_feature($1, $2, $3::jsonb, $4, null)",
        [outsider.workspaceId, "orders.monthly", null, "goodwill"]
      )
    })
  )
  const unlimitedEntitlement = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select * from public.get_entitlement($1, $2)",
        [outsider.workspaceId, "orders.monthly"]
      )
      return result.rows[0] as {
        granted: boolean
        source: string
        value: unknown
      }
    }
  )
  const unlimitedLimit = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.get_limit($1, 'orders.monthly') as value",
        [outsider.workspaceId]
      )
      return (result.rows[0] as { value: unknown }).value
    }
  )
  const unlimitedUsable = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.can_use_feature($1, 'orders.monthly') as value",
        [outsider.workspaceId]
      )
      return (result.rows[0] as { value: boolean }).value
    }
  )
  check(
    "an unlimited grant reads back as unlimited, not as a failure",
    unlimitedGrant.ok &&
      unlimitedEntitlement.granted === true &&
      unlimitedEntitlement.source === "GRANT" &&
      unlimitedEntitlement.value === null &&
      unlimitedLimit === null &&
      unlimitedUsable === true,
    {
      unlimitedGrant,
      unlimitedEntitlement,
      unlimitedLimit,
      unlimitedUsable,
    }
  )

  const unlimitedBoolean = await expectCode(
    () =>
      db.user(operator.userId, undefined, async (client) => {
        await client.query(
          "select public.admin_grant_feature($1, $2, $3::jsonb, $4, null)",
          [outsider.workspaceId, "analytics.advanced", null, "nonsense"]
        )
      }),
    "22023"
  )
  check(
    "only a numeric feature can be granted as unlimited",
    unlimitedBoolean.ok,
    unlimitedBoolean.error
  )

  const unlimitedPlan = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query(
        "select public.admin_save_plan($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)",
        [
          freePlanId,
          "Free",
          "",
          10,
          JSON.stringify([{ currency: "BDT", interval: "MONTHLY", amountMinor: 0 }]),
          JSON.stringify({ "orders.monthly": null, "stores.max": 1 }),
          false,
        ]
      )
    })
  )
  check(
    "a plan with an unlimited entitlement can be saved",
    unlimitedPlan.ok,
    unlimitedPlan
  )

  // -------------------------------------------------------------------------
  // Retrying failed work
  // -------------------------------------------------------------------------

  const deadLetter = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `insert into public.tenant_outbox_events
           (workspace_id, topic, payload, idempotency_key, status, attempts, last_error)
         values ($1, 'order.paid', '{}'::jsonb, 'admin-test-dead', 'DEAD_LETTER', 5,
                 'No recipients in this workspace')
         returning id::text as id`,
        [outsider.workspaceId]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  if (!deadLetter.ok) throw new Error("could not seed dead-letter job")
  const deadLetterId = deadLetter.value

  const retry = await attempt(() =>
    db.user(operator.userId, undefined, async (client) => {
      await client.query("select public.admin_retry_outbox_event($1, $2)", [
        deadLetterId,
        "mailbox rebuilt",
      ])
    })
  )
  const afterRetry = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, attempts, last_error from public.tenant_outbox_events where id = $1",
      [deadLetterId]
    )
    return result.rows[0] as {
      status: string
      attempts: number
      last_error: string | null
    }
  })
  check(
    "a dead-lettered job can be requeued with its full retry budget",
    retry.ok &&
      afterRetry.status === "PENDING" &&
      afterRetry.attempts === 0 &&
      afterRetry.last_error === null,
    { retry, afterRetry }
  )

  const secondRetry = await expectCode(
    () =>
      db.user(operator.userId, undefined, async (client) => {
        await client.query("select public.admin_retry_outbox_event($1, $2)", [
          deadLetterId,
          "again",
        ])
      }),
    "22023"
  )
  check(
    "an already-queued job cannot be retried again",
    secondRetry.ok,
    secondRetry.error
  )

  const deliveredRow = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `insert into public.tenant_outbox_events
           (workspace_id, topic, payload, idempotency_key, status, delivered_at)
         values ($1, 'order.paid', '{}'::jsonb, 'admin-test-delivered', 'DELIVERED', now())
         returning id::text as id`,
        [outsider.workspaceId]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  if (!deliveredRow.ok) throw new Error("could not seed delivered job")

  const deliveredRetry = await expectCode(
    () =>
      db.user(operator.userId, undefined, async (client) => {
        await client.query("select public.admin_retry_outbox_event($1, $2)", [
          deliveredRow.value,
          "resend it",
        ])
      }),
    "22023"
  )
  check(
    "a delivered job is not sent again",
    deliveredRow.ok && deliveredRetry.ok,
    { deliveredRow, deliveredRetry }
  )

  const outsiderRetry = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select public.admin_retry_outbox_event($1, $2)", [
          deadLetterId,
          "not mine to do",
        ])
      }),
    "42501"
  )
  check(
    "a merchant cannot retry platform jobs",
    outsiderRetry.ok,
    outsiderRetry.error
  )

  // -------------------------------------------------------------------------
  // Every one of those actions is on the record
  // -------------------------------------------------------------------------

  const actionAudit = await db.service(async (client) => {
    const result = await client.query(
      `select action, details from public.platform_audit_log
       where actor_id = $1 and action in (
         'workspace.suspended', 'workspace.reactivated',
         'store.suspended', 'store.reactivated',
         'profile.suspended', 'profile.reactivated',
         'feature.granted', 'feature.revoked',
         'job.retried'
       )`,
      [operator.userId]
    )
    return result.rows as { action: string; details: { reason?: unknown } }[]
  })
  const auditedActions = new Set(actionAudit.map((row) => row.action))
  check(
    "every operator action of this slice is audited, with a reason",
    auditedActions.size === 9 &&
      actionAudit.every((row) => typeof row.details?.reason === "string"),
    [...auditedActions]
  )

  finish("admin")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
