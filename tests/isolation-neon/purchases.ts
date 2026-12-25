/**
 * Paid marketplace purchases — Neon/PGlite port of tests/isolation/purchases.ts.
 */
import {
  attempt,
  createChecker,
  createWorkspaceFor,
  expectCode,
  grantPlatformAdmin,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

type PriceRow = {
  id: string
  entitlement_type: string
  currency: string
  amount_minor: number
  active: boolean
  active_to: unknown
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
  const ownerUser = await seedUser(db, {
    email: "purchase-owner@example.com",
    fullName: "Owner Tester",
  })
  const operatorUser = await seedUser(db, {
    email: "purchase-operator@example.com",
    fullName: "Operator Tester",
  })
  const outsiderUser = await seedUser(db, {
    email: "purchase-outsider@example.com",
    fullName: "Outsider Tester",
  })
  await grantPlatformAdmin(db, operatorUser.id, operatorUser.email, "purchase test")

  const ownerWorkspace = await createWorkspaceFor(db, {
    userId: ownerUser.id,
    name: "owner Workspace",
    slug: "purchase-owner-workspace",
  })
  const outsiderWorkspace = await createWorkspaceFor(db, {
    userId: outsiderUser.id,
    name: "outsider Workspace",
    slug: "purchase-outsider-workspace",
  })

  // -------------------------------------------------------------------------
  // Make one variant a paid section, snapshotting what it was
  // -------------------------------------------------------------------------

  const variant = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id, lifecycle::text as lifecycle, registry_key from public.marketplace_variants order by registry_key limit 1"
    )
    return result.rows[0] as
      | { id: string; lifecycle: string; registry_key: string | null }
      | undefined
  })
  if (!variant) throw new Error("no marketplace variant to test with")

  const snapshotPrices = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, entitlement_type::text as entitlement_type,
              currency, amount_minor, active, active_to
       from public.marketplace_prices where variant_id = $1`,
      [variant.id]
    )
    return result.rows as PriceRow[]
  })

  const setPrice = await attempt(() =>
    db.user(operatorUser.id, undefined, async (client) => {
      await client.query(
        "select * from public.admin_save_marketplace_variant($1, 'PUBLISHED', 'PURCHASE', 'USD', 1500)",
        [variant.id]
      )
    })
  )
  if (!setPrice.ok) {
    check("an operator can promote a variant to PURCHASE", false, setPrice)
    return
  }

  // -------------------------------------------------------------------------
  // The gate refuses an unbought premium section
  // -------------------------------------------------------------------------

  const unownedGate = await canInstall(
    db,
    ownerUser.id,
    ownerWorkspace.id,
    variant.id
  )
  check(
    "an unbought premium section is refused",
    unownedGate?.allowed === false &&
      unownedGate.reason === "PURCHASE_REQUIRED",
    unownedGate
  )

  // -------------------------------------------------------------------------
  // Recording the purchase
  // -------------------------------------------------------------------------

  const outsiderPurchase = await expectCode(
    () =>
      db.user(outsiderUser.id, outsiderWorkspace.id, async (client) => {
        await client.query(
          "select * from public.admin_record_marketplace_purchase($1, $2, 1500, 'USD', 'NOT-MINE', 'not mine to do')",
          [ownerWorkspace.id, variant.id]
        )
      }),
    "42501"
  )
  check(
    "a merchant cannot record a purchase",
    outsiderPurchase.ok,
    outsiderPurchase.error
  )

  const purchase = await attempt(() =>
    db.user(operatorUser.id, undefined, async (client) => {
      const result = await client.query(
        "select public.admin_record_marketplace_purchase($1, $2, 1500, 'USD', 'BANK-1', 'paid by transfer') as id",
        [ownerWorkspace.id, variant.id]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  check(
    "an operator can record a purchase",
    purchase.ok && typeof purchase.value === "string",
    purchase
  )
  if (!purchase.ok) return
  const purchaseId = purchase.value

  const libraryRow = await db.service(async (client) => {
    const result = await client.query(
      `select source::text as source, status::text as status, source_id::text as source_id
       from public.workspace_library_items
       where workspace_id = $1 and variant_id = $2 and status = 'ACTIVE'`,
      [ownerWorkspace.id, variant.id]
    )
    return result.rows[0] as {
      source: string
      status: string
      source_id: string
    } | undefined
  })
  check(
    "the purchase writes an active PURCHASE library row",
    libraryRow?.source === "PURCHASE" && libraryRow?.source_id === purchaseId,
    libraryRow
  )

  const gate = await canInstall(db, ownerUser.id, ownerWorkspace.id, variant.id)
  check(
    "the install gate now resolves the section as owned by purchase",
    gate?.allowed === true && gate.source === "PURCHASE",
    gate
  )

  const attemptRow = await db.service(async (client) => {
    const result = await client.query(
      `select context::text as context, status::text as status, amount_minor
       from public.platform_payment_attempts where purchase_id = $1`,
      [purchaseId]
    )
    return result.rows[0] as {
      context: string
      status: string
      amount_minor: number
    } | undefined
  })
  check(
    "the purchase is recorded in the platform ledger",
    attemptRow?.context === "MARKETPLACE" &&
      attemptRow?.status === "SUCCEEDED" &&
      attemptRow?.amount_minor === 1500,
    attemptRow
  )

  const duplicate = await expectCode(
    () =>
      db.user(operatorUser.id, undefined, async (client) => {
        await client.query(
          "select * from public.admin_record_marketplace_purchase($1, $2, 1500, 'USD', 'BANK2-1', 'again')",
          [ownerWorkspace.id, variant.id]
        )
      }),
    "22023"
  )
  check(
    "the same section cannot be bought twice",
    duplicate.ok,
    duplicate.error
  )

  // -------------------------------------------------------------------------
  // Restore the catalogue exactly
  // -------------------------------------------------------------------------

  const restoreErrors: string[] = []
  const restoredIds = snapshotPrices.map((price) => price.id)

  try {
    await db.service(async (client) => {
      if (restoredIds.length > 0) {
        await client.query(
          "delete from public.marketplace_prices where variant_id = $1 and not (id = any($2::uuid[]))",
          [variant.id, restoredIds]
        )
      } else {
        await client.query(
          "delete from public.marketplace_prices where variant_id = $1",
          [variant.id]
        )
      }

      for (const price of snapshotPrices) {
        await client.query(
          `update public.marketplace_prices
           set entitlement_type = $2::public.marketplace_entitlement_type,
               currency = $3, amount_minor = $4, active = $5, active_to = $6
           where id = $1`,
          [
            price.id,
            price.entitlement_type,
            price.currency,
            price.amount_minor,
            price.active,
            price.active_to,
          ]
        )
      }

      await client.query(
        "update public.marketplace_variants set lifecycle = $2::public.marketplace_lifecycle where id = $1",
        [variant.id, variant.lifecycle]
      )
    })
  } catch (error) {
    restoreErrors.push(error instanceof Error ? error.message : String(error))
  }

  const afterPrices = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id, active from public.marketplace_prices where variant_id = $1",
      [variant.id]
    )
    return result.rows as { id: string; active: boolean }[]
  })
  const activeAfter = afterPrices
    .filter((price) => price.active)
    .map((price) => price.id)
    .sort()
  const activeBefore = snapshotPrices
    .filter((price) => price.active)
    .map((price) => price.id)
    .sort()
  check(
    "the catalogue is restored exactly",
    restoreErrors.length === 0 &&
      JSON.stringify(activeAfter) === JSON.stringify(activeBefore),
    { restoreErrors, activeAfter, activeBefore }
  )

  finish("purchases")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
