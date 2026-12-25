/**
 * Conversion tracking — Neon/PGlite port of tests/isolation/conversions.ts.
 *
 * The Supabase-era masked read was a direct table SELECT with a column grant
 * that excluded token_ciphertext. The Neon baseline must enforce the same rule
 * through RLS/service separation, so the masked configuration is read through
 * the new SECURITY DEFINER `get_store_conversion_integration()` RPC and a
 * direct table SELECT exposes no rows.
 */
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
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

type Fixture = {
  userId: string
  workspaceId: string
  storeId: string
  email: string
}

async function createUser(db: IsolationDb, name: string) {
  const user = await seedUser(db, {
    email: `conversion-${name}@example.com`,
    fullName: `${name} Tester`,
  })
  return user
}

async function createFixture(db: IsolationDb, name: string): Promise<Fixture> {
  const owner = await createUser(db, name)
  const workspace = await createWorkspaceFor(db, {
    userId: owner.id,
    name: `${name} Workspace`,
    slug: `${name}-conv-workspace`,
  })
  const store = await createStoreFor(db, {
    userId: owner.id,
    workspaceId: workspace.id,
    name: `${name} Store`,
    subdomain: `${name}-conv`,
  })

  await db.service(async (client) => {
    await client.query(
      "update public.stores set status = 'PUBLISHED' where id = $1",
      [store.id]
    )
    await client.query(
      `insert into public.products
         (workspace_id, store_id, title, price_minor, currency, availability)
       values ($1, $2, $3, 2500, 'USD', 'AVAILABLE')`,
      [workspace.id, store.id, `${name} Product`]
    )
  })

  return {
    userId: owner.id,
    workspaceId: workspace.id,
    storeId: store.id,
    email: owner.email,
  }
}

async function paidOrder(
  db: IsolationDb,
  fixture: Fixture,
  key: string,
  consent: Record<string, boolean>
) {
  return db.service(async (client) => {
    const created = await client.query(
      "select * from public.create_order($1, 1, $2::jsonb, null, $3)",
      [
        fixture.storeId,
        JSON.stringify({
          email: `shopper-${key}@example.com`,
          name: "Test Shopper",
          phone: "+1 (555) 000-0000",
          consent,
        }),
        `conv-${key}`,
      ]
    )
    const order = created.rows[0] as { id: string; public_id: string }
    await client.query(
      "update public.orders set status = 'PAID', paid_at = now() where id = $1",
      [order.id]
    )
    return order
  })
}

withIsolationDb(async (db) => {
  const owner = await createFixture(db, "owner")
  const outsider = await createFixture(db, "outsider")
  const staff = await createUser(db, "staff")
  await addMembership(db, {
    workspaceId: owner.workspaceId,
    userId: staff.id,
    role: "STAFF",
  })

  // -------------------------------------------------------------------------
  // The plan gate
  // -------------------------------------------------------------------------

  const outsiderStoreId = outsider.storeId
  const planGate = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query(
          "select public.save_store_conversion_integration($1, $2, null, true)",
          [outsiderStoreId, "2222222222"]
        )
      }),
    "42501"
  )
  check(
    "a plan without conversion tracking is refused",
    planGate.ok,
    planGate.error
  )

  await grantEntitlement(db, {
    workspaceId: owner.workspaceId,
    featureKey: "integrations.meta_conversion",
    value: true,
    reason: "conversion test grant",
  })

  // -------------------------------------------------------------------------
  // Configuring the integration
  // -------------------------------------------------------------------------

  const directWrite = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      await client.query(
        `insert into public.store_conversion_integrations
           (workspace_id, store_id, provider, enabled, pixel_id)
         values ($1, $2, 'META', true, '1111111111')`,
        [owner.workspaceId, owner.storeId]
      )
    })
  )
  check(
    "a merchant cannot write the integration table directly",
    !directWrite.ok,
    directWrite
  )

  const staffSave = await expectCode(
    () =>
      db.user(staff.id, owner.workspaceId, async (client) => {
        await client.query(
          "select public.save_store_conversion_integration($1, $2, null, true)",
          [owner.storeId, "1111111111"]
        )
      }),
    "42501"
  )
  check(
    "a STAFF member cannot configure tracking",
    staffSave.ok,
    staffSave.error
  )

  const noPixel = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query(
          "select public.save_store_conversion_integration($1, null, null, true)",
          [owner.storeId]
        )
      }),
    "22023"
  )
  check("enabling without a Pixel id is refused", noPixel.ok, noPixel.error)

  const save = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      await client.query(
        `select public.save_store_conversion_integration(
           $1, $2, $3, true, true, $4, $5
         )`,
        [
          owner.storeId,
          "1234567890",
          "TEST12345",
          "ciphertext-placeholder-value",
          "…abcd",
        ]
      )
    })
  )
  check("an owner can configure tracking", save.ok, save)

  // -------------------------------------------------------------------------
  // The token is write-only
  // -------------------------------------------------------------------------

  const masked = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.get_store_conversion_integration($1)",
        [owner.storeId]
      )
      return result.rows[0] as {
        pixel_id: string | null
        token_hint: string | null
        enabled: boolean
      }
    })
  )
  check(
    "a member can read the masked configuration",
    masked.ok &&
      masked.value.pixel_id === "1234567890" &&
      masked.value.token_hint === "…abcd" &&
      masked.value.enabled === true,
    masked
  )

  const tokenRead = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      const result = await client.query(
        "select token_ciphertext from public.store_conversion_integrations where store_id = $1",
        [owner.storeId]
      )
      return result.rows
    })
  )
  check(
    "the token column cannot be read by a client",
    !tokenRead.ok || tokenRead.value.length === 0,
    tokenRead
  )

  const secret = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      await client.query("select * from public.conversion_integration_secret($1)", [
        owner.storeId,
      ])
    })
  )
  check(
    "a merchant cannot call the secret reader",
    !secret.ok,
    secret
  )

  // -------------------------------------------------------------------------
  // Tenant isolation
  // -------------------------------------------------------------------------

  const outsiderRows = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select id from public.store_conversion_integrations where store_id = $1",
        [owner.storeId]
      )
      return result.rows
    }
  )
  check(
    "another workspace reads none of this integration",
    outsiderRows.length === 0,
    outsiderRows
  )

  const outsiderSave = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query(
          "select public.save_store_conversion_integration($1, $2, null, true)",
          [owner.storeId, "9999999999"]
        )
      }),
    "42501"
  )
  check(
    "a non-member cannot configure another store",
    outsiderSave.ok,
    outsiderSave.error
  )

  // -------------------------------------------------------------------------
  // A verified payment produces a Purchase
  // -------------------------------------------------------------------------

  const order = await paidOrder(db, owner, "one", { marketing: true })
  const events = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, name::text as name, source::text as source,
              event_id, value_minor, currency, order_id::text as order_id
       from public.conversion_events where store_id = $1`,
      [owner.storeId]
    )
    return result.rows as {
      id: string
      name: string
      source: string
      event_id: string
      value_minor: number
      currency: string
      order_id: string
    }[]
  })
  const purchase = events.find((event) => event.name === "PURCHASE")
  check(
    "a paid order records a server-side Purchase",
    purchase?.source === "SERVER" &&
      purchase?.event_id === `purchase:${order.public_id}` &&
      purchase?.value_minor === 2500 &&
      purchase?.currency === "USD",
    { events, publicId: order.public_id }
  )

  const deliveries = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, status::text as status, attempts, conversion_event_id::text as conversion_event_id
       from public.conversion_deliveries where store_id = $1`,
      [owner.storeId]
    )
    return result.rows as {
      id: string
      status: string
      attempts: number
      conversion_event_id: string
    }[]
  })
  check(
    "the Purchase is queued for delivery",
    deliveries.length === 1 &&
      deliveries[0]?.status === "PENDING" &&
      deliveries[0]?.conversion_event_id === purchase?.id,
    deliveries
  )

  const repeatEventId = await db.service(async (client) => {
    const result = await client.query(
      `select public.record_conversion_event(
         $1, 'PURCHASE'::public.conversion_event_name, 'SERVER'::public.conversion_event_source,
         $2, now(), null, 2500, 'USD', $3, $4::jsonb
       ) as id`,
      [
        owner.storeId,
        `purchase:${order.public_id}`,
        order.id,
        JSON.stringify({ marketing: true }),
      ]
    )
    return (result.rows[0] as { id: string }).id
  })
  const afterDedup = await db.scalar<number>(
    "select count(*)::int from public.conversion_deliveries where store_id = $1",
    [owner.storeId]
  )
  check(
    "recording the same conversion twice changes nothing",
    repeatEventId === purchase?.id && afterDedup === 1,
    { repeatEventId, purchaseId: purchase?.id, deliveries: afterDedup }
  )

  // -------------------------------------------------------------------------
  // Consent
  // -------------------------------------------------------------------------

  await db.service(async (client) => {
    await client.query(
      "update public.store_settings set analytics_consent_mode = 'REQUIRED' where store_id = $1",
      [owner.storeId]
    )
  })

  await paidOrder(db, owner, "two", {})
  const requiredEvents = await db.service(async (client) => {
    const result = await client.query(
      "select event_id from public.conversion_events where store_id = $1",
      [owner.storeId]
    )
    return result.rows
  })
  const requiredDeliveries = await db.service(async (client) => {
    const result = await client.query(
      "select id from public.conversion_deliveries where store_id = $1",
      [owner.storeId]
    )
    return result.rows
  })
  check(
    "without consent the event is recorded but not dispatched",
    requiredEvents.length === 2 && requiredDeliveries.length === 1,
    { events: requiredEvents.length, deliveries: requiredDeliveries.length }
  )

  await paidOrder(db, owner, "three", { marketing: true })
  const grantedDeliveries = await db.scalar<number>(
    "select count(*)::int from public.conversion_deliveries where store_id = $1",
    [owner.storeId]
  )
  check(
    "with consent the conversion is queued",
    grantedDeliveries === 2,
    grantedDeliveries
  )

  // -------------------------------------------------------------------------
  // The delivery queue
  // -------------------------------------------------------------------------

  const clientClaim = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query("select * from public.claim_conversion_deliveries(5)")
      }),
    "42501"
  )
  check(
    "a merchant cannot claim deliveries",
    clientClaim.ok,
    clientClaim.error
  )

  const claimed = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.claim_conversion_deliveries(5)"
      )
      return result.rows as { delivery_id: string; attempts: number }[]
    })
  )
  check(
    "the service role can claim due deliveries",
    claimed.ok &&
      claimed.value.length === 2 &&
      claimed.value[0]?.attempts === 1,
    claimed
  )
  if (!claimed.ok) return

  const deliveryId = claimed.value[0]!.delivery_id
  await db.service(async (client) => {
    await client.query(
      "select public.settle_conversion_delivery($1, true, null, $2::jsonb)",
      [deliveryId, JSON.stringify({ events_received: 1 })]
    )
  })
  const delivered = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, delivered_at from public.conversion_deliveries where id = $1",
      [deliveryId]
    )
    return result.rows[0] as { status: string; delivered_at: unknown }
  })
  check(
    "a delivered conversion is marked delivered",
    delivered.status === "DELIVERED" && delivered.delivered_at !== null,
    delivered
  )

  // -------------------------------------------------------------------------
  // Failure, dead-letter and operator retry
  // -------------------------------------------------------------------------

  const failingId = claimed.value[1]!.delivery_id
  for (let attemptIndex = 0; attemptIndex < 6; attemptIndex += 1) {
    await db.service(async (client) => {
      await client.query(
        "update public.conversion_deliveries set next_attempt_at = now() - interval '1 second' where id = $1",
        [failingId]
      )
      await client.query("select * from public.claim_conversion_deliveries(100)")
      await client.query(
        "select public.settle_conversion_delivery($1, false, $2, null)",
        [failingId, "Meta 500: temporary"]
      )
    })
  }
  const dead = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, attempts from public.conversion_deliveries where id = $1",
      [failingId]
    )
    return result.rows[0] as { status: string; attempts: number }
  })
  check(
    "a delivery past the attempt ceiling is dead-lettered",
    dead.status === "FAILED",
    dead
  )

  const merchantRetry = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query(
          "select public.requeue_conversion_delivery($1, $2)",
          [failingId, "please"]
        )
      }),
    "42501"
  )
  check(
    "a merchant cannot retry a dead delivery",
    merchantRetry.ok,
    merchantRetry.error
  )

  const operatorUser = await createUser(db, "operator")
  await grantPlatformAdmin(db, operatorUser.id, operatorUser.email, "conversion test")

  const retry = await attempt(() =>
    db.user(operatorUser.id, undefined, async (client) => {
      await client.query(
        "select public.requeue_conversion_delivery($1, $2)",
        [failingId, "provider recovered"]
      )
    })
  )
  const requeued = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status, attempts from public.conversion_deliveries where id = $1",
      [failingId]
    )
    return result.rows[0] as { status: string; attempts: number }
  })
  check(
    "an operator can requeue a dead delivery with a fresh budget",
    retry.ok && requeued.status === "PENDING" && requeued.attempts === 0,
    { retry, requeued }
  )

  // -------------------------------------------------------------------------
  // Disabling stops new deliveries but keeps the record
  // -------------------------------------------------------------------------

  await db.service(async (client) => {
    await client.query(
      "update public.store_settings set analytics_consent_mode = 'OPTIONAL' where store_id = $1",
      [owner.storeId]
    )
  })
  await db.user(owner.userId, owner.workspaceId, async (client) => {
    await client.query(
      "select public.save_store_conversion_integration($1, $2, null, false)",
      [owner.storeId, "1234567890"]
    )
  })

  await paidOrder(db, owner, "four", { marketing: true })
  const afterDisableEvents = await db.scalar<number>(
    "select count(*)::int from public.conversion_events where store_id = $1",
    [owner.storeId]
  )
  const afterDisableDeliveries = await db.scalar<number>(
    "select count(*)::int from public.conversion_deliveries where store_id = $1",
    [owner.storeId]
  )
  check(
    "a disabled integration records the event but queues nothing",
    afterDisableEvents === 4 && afterDisableDeliveries === 2,
    { events: afterDisableEvents, deliveries: afterDisableDeliveries }
  )

  await db.user(owner.userId, owner.workspaceId, async (client) => {
    await client.query(
      "select public.remove_store_conversion_integration($1)",
      [owner.storeId]
    )
  })
  const removed = await db.service(async (client) => {
    const result = await client.query(
      "select id from public.store_conversion_integrations where store_id = $1",
      [owner.storeId]
    )
    return result.rows
  })
  check("removing the integration deletes it", removed.length === 0, removed)

  finish("conversions")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
