/**
 * Marketplace catalogue, ownership and install gate — Neon/PGlite port of
 * tests/isolation/marketplace.ts.
 */
import { publishedRegistryKeys } from "../../lib/marketplace/catalog.ts"
import { createStarterDocument } from "../../lib/sections/starter.ts"
import { sectionKey } from "../../lib/sections/types.ts"
import {
  addMembership,
  attempt,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  expectCode,
  grantEntitlement,
  grantPlatformAdmin,
  seedUser,
  withIsolationDb,
  type Attempt,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

const PREMIUM_KEY = "gallery/grid@1"
const FREE_KEY = "hero/split@1"

type DecisionRow = {
  registry_key: string
  allowed: boolean
  source: string | null
  reason: string | null
}

type VariantRow = { id: string; item_id: string; registry_key: string | null }

async function variantByKey(db: IsolationDb, registryKey: string): Promise<VariantRow> {
  const row = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id, item_id::text as item_id, registry_key from public.marketplace_variants where registry_key = $1",
      [registryKey]
    )
    return result.rows[0] as VariantRow | undefined
  })
  if (!row) throw new Error(`no catalogue variant for ${registryKey}`)
  return row
}

async function syncInstallations(
  db: IsolationDb,
  userId: string,
  workspaceId: string,
  storeId: string,
  registryKeys: string[],
  newRegistryKeys: string[]
): Promise<Attempt<DecisionRow[]>> {
  return attempt(() =>
    db.user(userId, workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.sync_section_installations($1, $2, $3::text[], $4::text[])",
        [workspaceId, storeId, registryKeys, newRegistryKeys]
      )
      return result.rows as DecisionRow[]
    })
  )
}

async function library(db: IsolationDb, workspaceId: string) {
  return db.service(async (client) => {
    const result = await client.query(
      `select variant_id::text as variant_id, source::text as source, status::text as status
       from public.workspace_library_items
       where workspace_id = $1 and status = 'ACTIVE'`,
      [workspaceId]
    )
    return result.rows as { variant_id: string; source: string }[]
  })
}

async function installations(db: IsolationDb, storeId: string) {
  return db.service(async (client) => {
    const result = await client.query(
      `select variant_id::text as variant_id, removed_at
       from public.section_installations where store_id = $1`,
      [storeId]
    )
    return (result.rows as { variant_id: string; removed_at: unknown }[]).filter(
      (row) => row.removed_at === null
    )
  })
}

async function canInstall(
  db: IsolationDb,
  userId: string,
  workspaceId: string,
  variantId: string
) {
  return db.user(userId, workspaceId, async (client) => {
    const result = await client.query(
      "select * from public.can_install_section($1, $2)",
      [workspaceId, variantId]
    )
    return result.rows[0] as {
      allowed: boolean
      source: string | null
      reason: string | null
    }
  })
}

withIsolationDb(async (db) => {
  // -------------------------------------------------------------------------
  // Catalogue matches the compiled registry
  // -------------------------------------------------------------------------

  const catalogRows = await db.service(async (client) => {
    const result = await client.query("select registry_key from public.marketplace_variants")
    return result.rows as { registry_key: string | null }[]
  })
  const catalogKeys = catalogRows
    .map((row) => row.registry_key)
    .filter((key): key is string => typeof key === "string")
    .sort()
  const expectedKeys = [...publishedRegistryKeys()].sort()
  check(
    "the catalogue covers exactly the published registry",
    JSON.stringify(catalogKeys) === JSON.stringify(expectedKeys),
    {
      missing: expectedKeys.filter((key) => !catalogKeys.includes(key)),
      extra: catalogKeys.filter((key) => !expectedKeys.includes(key)),
    }
  )

  const priceRows = await db.service(async (client) => {
    const result = await client.query(
      "select variant_id::text as variant_id, entitlement_type::text as entitlement_type, active, active_to from public.marketplace_prices where active = true"
    )
    return result.rows as {
      variant_id: string
      entitlement_type: string
      active_to: unknown
    }[]
  })
  const variantRows = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id, registry_key from public.marketplace_variants"
    )
    return result.rows as { id: string; registry_key: string | null }[]
  })
  const freeByVariant = new Map(
    priceRows
      .filter((price) => price.active_to === null)
      .map((price) => [price.variant_id, price.entitlement_type])
  )
  const priceByKey = new Map(
    variantRows.map((variant) => [
      variant.registry_key,
      freeByVariant.get(variant.id) ?? "FREE",
    ])
  )
  const starterKeys = createStarterDocument().sections.map((section) =>
    sectionKey(section.component, section.variant, section.version)
  )
  check(
    "every starter-template section is available on the free plan",
    starterKeys.every((key) => priceByKey.get(key) === "FREE"),
    starterKeys.filter((key) => priceByKey.get(key) !== "FREE")
  )

  // -------------------------------------------------------------------------
  // Fixtures and operator
  // -------------------------------------------------------------------------

  const ownerUser = await seedUser(db, {
    email: "marketplace-owner@example.com",
    fullName: "Owner Tester",
  })
  const outsiderUser = await seedUser(db, {
    email: "marketplace-outsider@example.com",
    fullName: "Outsider Tester",
  })
  const operatorUser = await seedUser(db, {
    email: "marketplace-operator@example.com",
    fullName: "Operator Tester",
  })
  await grantPlatformAdmin(db, operatorUser.id, operatorUser.email, "test")

  const ownerWorkspace = await createWorkspaceFor(db, {
    userId: ownerUser.id,
    name: "owner Co",
    slug: "marketplace-owner-workspace",
  })
  const ownerStore = await createStoreFor(db, {
    userId: ownerUser.id,
    workspaceId: ownerWorkspace.id,
    name: "owner Store",
    subdomain: "marketplace-owner",
    currency: "USD",
  })
  const outsiderWorkspace = await createWorkspaceFor(db, {
    userId: outsiderUser.id,
    name: "outsider Co",
    slug: "marketplace-outsider-workspace",
  })
  const outsiderStore = await createStoreFor(db, {
    userId: outsiderUser.id,
    workspaceId: outsiderWorkspace.id,
    name: "outsider Store",
    subdomain: "marketplace-outsider",
    currency: "USD",
  })

  const owner = {
    userId: ownerUser.id,
    workspaceId: ownerWorkspace.id,
    storeId: ownerStore.id,
  }
  const outsider = {
    userId: outsiderUser.id,
    workspaceId: outsiderWorkspace.id,
    storeId: outsiderStore.id,
  }
  const freeVariant = await variantByKey(db, FREE_KEY)

  const promoted: Array<{
    variantId: string
    originalActivePriceId: string | undefined
  }> = []

  async function promoteToPlan(registryKey: string) {
    const variant = await variantByKey(db, registryKey)
    const existing = await db.service(async (client) => {
      const result = await client.query(
        "select id::text as id, active from public.marketplace_prices where variant_id = $1",
        [variant.id]
      )
      return result.rows as { id: string; active: boolean }[]
    })
    promoted.push({
      variantId: variant.id,
      originalActivePriceId: existing.find((row) => row.active)?.id,
    })

    const result = await attempt(() =>
      db.user(operatorUser.id, undefined, async (client) => {
        await client.query(
          "select * from public.admin_save_marketplace_variant($1, 'PUBLISHED', 'PLAN', 'USD', 0)",
          [variant.id]
        )
      })
    )
    return { variantId: variant.id, result }
  }

  // -------------------------------------------------------------------------
  // A free section installs, records ownership, and is idempotent
  // -------------------------------------------------------------------------

  const first = await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [FREE_KEY],
    [FREE_KEY]
  )
  check(
    "installing a free section is allowed",
    first.ok &&
      first.value[0]?.allowed === true &&
      first.value[0]?.source === "FREE",
    first
  )

  const freeLibrary = (await library(db, owner.workspaceId)).filter(
    (row) => row.variant_id === freeVariant.id
  )
  check(
    "a free install records ownership",
    freeLibrary.length === 1 && freeLibrary[0]?.source === "FREE",
    freeLibrary
  )
  check(
    "a free install records the placement",
    (await installations(db, owner.storeId)).some(
      (row) => row.variant_id === freeVariant.id
    )
  )

  await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [FREE_KEY],
    [FREE_KEY]
  )
  check(
    "installing twice changes nothing",
    (await library(db, owner.workspaceId)).filter(
      (row) => row.variant_id === freeVariant.id
    ).length === 1 &&
      (await installations(db, owner.storeId)).filter(
        (row) => row.variant_id === freeVariant.id
      ).length === 1
  )

  await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [],
    []
  )
  check(
    "emptying the page removes the placement",
    !(await installations(db, owner.storeId)).some(
      (row) => row.variant_id === freeVariant.id
    )
  )
  check(
    "but ownership survives it",
    (await library(db, owner.workspaceId)).some(
      (row) => row.variant_id === freeVariant.id
    )
  )

  // -------------------------------------------------------------------------
  // Promoting a variant to PLAN closes it to workspaces without an allowance
  // -------------------------------------------------------------------------

  const promotion = await promoteToPlan(PREMIUM_KEY)
  const premiumVariantId = promotion.variantId
  check(
    "an operator can promote a variant to PLAN",
    promotion.result.ok,
    promotion.result
  )

  const refusedAttempt = await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [PREMIUM_KEY],
    [PREMIUM_KEY]
  )
  check(
    "a Free workspace is refused a plan-included section",
    refusedAttempt.ok &&
      refusedAttempt.value[0]?.allowed === false &&
      refusedAttempt.value[0]?.reason === "PLAN_LIMIT_REACHED",
    refusedAttempt
  )
  check(
    "a refused install writes nothing",
    !(await library(db, owner.workspaceId)).some(
      (row) => row.variant_id === premiumVariantId
    ) &&
      !(await installations(db, owner.storeId)).some(
        (row) => row.variant_id === premiumVariantId
      )
  )

  const grandfathered = await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [PREMIUM_KEY],
    []
  )
  check(
    "a section already on the page is not gated again",
    grandfathered.ok && grandfathered.value.length === 0,
    grandfathered
  )

  await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [],
    []
  )

  // -------------------------------------------------------------------------
  // A plan allowance makes it available
  // -------------------------------------------------------------------------

  await grantEntitlement(db, {
    workspaceId: owner.workspaceId,
    featureKey: "sections.plan_included",
    value: 1,
    reason: "marketplace test",
    issuedBy: operatorUser.id,
  })

  const withAllowance = await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [PREMIUM_KEY],
    [PREMIUM_KEY]
  )
  check(
    "an included section installs when the plan allows it",
    withAllowance.ok &&
      withAllowance.value[0]?.allowed === true &&
      withAllowance.value[0]?.source === "PLAN",
    withAllowance
  )
  check(
    "and it is recorded as plan-owned",
    (await library(db, owner.workspaceId)).some(
      (row) => row.variant_id === premiumVariantId && row.source === "PLAN"
    )
  )

  const allowance = await db.user(
    owner.userId,
    owner.workspaceId,
    async (client) => {
      const result = await client.query(
        "select * from public.workspace_marketplace_allowance($1)",
        [owner.workspaceId]
      )
      return result.rows[0] as {
        hard_limit: number
        used: number
        remaining: number
      }
    }
  )
  check(
    "the allowance reports the consumed slot",
    allowance.hard_limit === 1 &&
      allowance.used === 1 &&
      allowance.remaining === 0,
    allowance
  )

  // -------------------------------------------------------------------------
  // A batch cannot take more slots than the plan has
  // -------------------------------------------------------------------------

  const secondKey = "features/grid@1"
  const secondPromotion = await promoteToPlan(secondKey)

  await db.service(async (client) => {
    await client.query(
      "delete from public.workspace_library_items where workspace_id = $1 and source = 'PLAN'",
      [owner.workspaceId]
    )
  })
  await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [],
    []
  )

  const batch = await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [PREMIUM_KEY, secondKey],
    [PREMIUM_KEY, secondKey]
  )
  const decisions = batch.ok ? batch.value : []
  const grantedKeys = decisions.filter(
    (row) => row.allowed && row.source === "PLAN"
  )
  const refusedKeys = decisions.filter(
    (row) => row.reason === "PLAN_LIMIT_REACHED"
  )
  check(
    "a batch never grants more slots than the plan has",
    batch.ok &&
      secondPromotion.result.ok &&
      grantedKeys.length === 1 &&
      refusedKeys.length === 1,
    decisions
  )

  const planRowsAfterBatch = (await library(db, owner.workspaceId)).filter(
    (row) => row.source === "PLAN"
  )
  const placementsAfterBatch = (await installations(db, owner.storeId)).filter(
    (row) =>
      row.variant_id === premiumVariantId ||
      row.variant_id === secondPromotion.variantId
  )
  check(
    "a partly refused batch writes nothing at all",
    planRowsAfterBatch.length === 0 && placementsAfterBatch.length === 0,
    { planRowsAfterBatch, placementsAfterBatch }
  )

  // -------------------------------------------------------------------------
  // Operator grants and revocations
  // -------------------------------------------------------------------------

  await db.service(async (client) => {
    await client.query(
      "delete from public.workspace_library_items where workspace_id = $1 and variant_id = $2",
      [owner.workspaceId, premiumVariantId]
    )
    await client.query(
      "delete from public.entitlement_grants where workspace_id = $1 and feature_key = 'sections.plan_included'",
      [owner.workspaceId]
    )
  })

  const grant = await attempt(() =>
    db.user(operatorUser.id, undefined, async (client) => {
      await client.query(
        "select * from public.admin_grant_marketplace_variant($1, $2, $3)",
        [owner.workspaceId, premiumVariantId, "support gesture"]
      )
    })
  )
  check("an operator can grant a section", grant.ok, grant)

  const granted = await canInstall(db, owner.userId, owner.workspaceId, premiumVariantId)
  check(
    "a granted section reports its source",
    granted?.allowed === true && granted.source === "GRANT",
    granted
  )

  const revoke = await attempt(() =>
    db.user(operatorUser.id, undefined, async (client) => {
      await client.query(
        "select public.admin_revoke_marketplace_variant($1, $2, $3)",
        [owner.workspaceId, premiumVariantId, "grant withdrawn"]
      )
    })
  )
  check("an operator can revoke a grant", revoke.ok, revoke)

  const afterRevoke = await canInstall(db, owner.userId, owner.workspaceId, premiumVariantId)
  check("a revoked section is refused again", afterRevoke?.allowed === false, afterRevoke)

  const auditRows = await db.service(async (client) => {
    const result = await client.query(
      `select action, actor_id::text as actor_id, details
       from public.platform_audit_log
       where action in ('marketplace.granted', 'marketplace.revoked')
         and target_id = $1
       order by created_at desc`,
      [owner.workspaceId]
    )
    return result.rows as { action: string; actor_id: string }[]
  })
  const actions = new Set(auditRows.map((row) => row.action))
  check(
    "granting and revoking are both audited",
    actions.has("marketplace.granted") &&
      actions.has("marketplace.revoked") &&
      auditRows.every((row) => row.actor_id === operatorUser.id),
    auditRows
  )

  // -------------------------------------------------------------------------
  // Ownership follows the item across a version bump
  // -------------------------------------------------------------------------

  const itemId = freeVariant.item_id
  const nextVersionKey = "hero/split@2"
  const versioned = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `insert into public.marketplace_variants (item_id, component, variant, version)
         values ($1, 'hero', 'split', 2)
         returning id::text as id`,
        [itemId]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  check("a v2 of an existing section can exist", versioned.ok, versioned)

  const versionBump = await syncInstallations(
    db,
    owner.userId,
    owner.workspaceId,
    owner.storeId,
    [nextVersionKey],
    [nextVersionKey]
  )
  check(
    "owning v1 lets a workspace install v2",
    versionBump.ok && versionBump.value[0]?.allowed === true,
    versionBump
  )

  // -------------------------------------------------------------------------
  // Refused for everyone who is not an admin of the workspace or platform
  // -------------------------------------------------------------------------

  const outsiderSync = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query(
          "select * from public.sync_section_installations($1, $2, $3::text[], $4::text[])",
          [owner.workspaceId, owner.storeId, [FREE_KEY], [FREE_KEY]]
        )
      }),
    "42501"
  )
  check(
    "a non-member cannot record installations",
    outsiderSync.ok,
    outsiderSync.error
  )

  const outsiderGrant = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query(
          "select * from public.admin_grant_marketplace_variant($1, $2, $3)",
          [owner.workspaceId, premiumVariantId, "not mine to give"]
        )
      }),
    "42501"
  )
  check(
    "a non-operator cannot grant a section",
    outsiderGrant.ok,
    outsiderGrant.error
  )

  const outsiderSyncCatalog = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query("select * from public.admin_sync_marketplace_catalog('[]'::jsonb)")
      }),
    "42501"
  )
  check(
    "a non-operator cannot sync the catalogue",
    outsiderSyncCatalog.ok,
    outsiderSyncCatalog.error
  )

  await addMembership(db, {
    workspaceId: owner.workspaceId,
    userId: outsider.userId,
    role: "STAFF",
  })

  const staffSync = await expectCode(
    () =>
      db.user(outsider.userId, owner.workspaceId, async (client) => {
        await client.query(
          "select * from public.sync_section_installations($1, $2, $3::text[], $4::text[])",
          [owner.workspaceId, owner.storeId, [FREE_KEY], [FREE_KEY]]
        )
      }),
    "42501"
  )
  check(
    "a STAFF member cannot record installations",
    staffSync.ok,
    staffSync.error
  )

  await db.service(async (client) => {
    await client.query(
      "delete from public.workspace_memberships where workspace_id = $1 and user_id = $2",
      [owner.workspaceId, outsider.userId]
    )
  })

  // -------------------------------------------------------------------------
  // Tenant isolation
  // -------------------------------------------------------------------------

  const foreignLibrary = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select variant_id from public.workspace_library_items where workspace_id = $1",
        [owner.workspaceId]
      )
      return result.rows
    })
  )
  check(
    "another workspace cannot see this workspace's library",
    foreignLibrary.ok && foreignLibrary.value.length === 0,
    foreignLibrary
  )

  const foreignInstalls = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select variant_id from public.section_installations where store_id = $1",
        [owner.storeId]
      )
      return result.rows
    })
  )
  check(
    "another workspace cannot see this store's installations",
    foreignInstalls.ok && foreignInstalls.value.length === 0,
    foreignInstalls
  )

  const publicCatalog = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      const result = await client.query(
        "select registry_key from public.marketplace_variants limit 1"
      )
      return result.rows
    })
  )
  check(
    "the catalogue is readable by any signed-in account",
    publicCatalog.ok && publicCatalog.value.length === 1,
    publicCatalog
  )

  // -------------------------------------------------------------------------
  // Price history is kept, not overwritten
  // -------------------------------------------------------------------------

  const activeBefore = promoted.find(
    (entry) => entry.variantId === premiumVariantId
  )
  const pricesBefore = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id from public.marketplace_prices where variant_id = $1",
      [premiumVariantId]
    )
    return result.rows as { id: string }[]
  })

  const repricing = await attempt(() =>
    db.user(operatorUser.id, undefined, async (client) => {
      await client.query(
        "select * from public.admin_save_marketplace_variant($1, 'PUBLISHED', 'FREE', 'USD', 0)",
        [premiumVariantId]
      )
    })
  )
  const afterPriceRows = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, entitlement_type::text as entitlement_type, active, active_to
       from public.marketplace_prices where variant_id = $1`,
      [premiumVariantId]
    )
    return result.rows as {
      id: string
      active: boolean
      active_to: unknown
    }[]
  })
  const addedRows = afterPriceRows.filter(
    (row) => !pricesBefore.some((before) => before.id === row.id)
  )
  check(
    "changing access appends exactly one price row",
    repricing.ok &&
      addedRows.length === 1 &&
      afterPriceRows.length === pricesBefore.length + 1,
    { added: addedRows.length, total: afterPriceRows.length }
  )
  check(
    "exactly one price is in force, and it is the new one",
    afterPriceRows.filter((row) => row.active).length === 1 &&
      addedRows[0]?.active === true,
    afterPriceRows
  )
  check(
    "the price it replaced is closed with a timestamp, not deleted",
    afterPriceRows.some(
      (row) =>
        !row.active &&
        row.active_to !== null &&
        row.id === activeBefore?.originalActivePriceId
    ),
    afterPriceRows
  )

  finish("marketplace")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
