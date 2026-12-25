/**
 * Offers isolation suite: coupons (limits, atomic redemption, tenant/RBAC
 * boundaries), incomplete-order dedupe and isolation, WhatsApp setting and the
 * WHATSAPP_CLICK analytics enum.
 */
import { recordIncompleteOrderFromDb } from "../../lib/offers/repository.ts"
import {
  addMembership,
  asQueryClient,
  attempt,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  expectCode,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

type Fixture = {
  userId: string
  workspaceId: string
  storeId: string
  productId: string
}

async function createFixture(db: IsolationDb, name: string): Promise<Fixture> {
  const user = await seedUser(db, {
    email: `offers-${name}@example.com`,
    fullName: `${name} Tester`,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Offers`,
    slug: `${name}-offers-workspace`,
  })
  const store = await createStoreFor(db, {
    userId: user.id,
    workspaceId: workspace.id,
    name: `${name} Store`,
    subdomain: `${name}-offers`,
  })

  const productId = await db.service(async (client) => {
    await client.query("update public.stores set status = 'PUBLISHED' where id = $1", [
      store.id,
    ])
    const result = await client.query(
      `insert into public.products
         (workspace_id, store_id, title, price_minor, currency, availability)
       values ($1, $2, $3, 10000, 'BDT', 'AVAILABLE')
       returning id::text as id`,
      [workspace.id, store.id, `${name} Product`]
    )
    return (result.rows[0] as { id: string }).id
  })

  return {
    userId: user.id,
    workspaceId: workspace.id,
    storeId: store.id,
    productId,
  }
}

type CouponOptions = {
  code?: string
  type?: "PERCENT" | "FIXED"
  percent?: number | null
  amountMinor?: number | null
  minOrderMinor?: number
  maxDiscountMinor?: number | null
  maxRedemptions?: number | null
  perPhoneLimit?: number
  expiresAt?: string | null
  isActive?: boolean
}

async function createCoupon(
  db: IsolationDb,
  fixture: Fixture,
  options: CouponOptions = {}
): Promise<string> {
  const value = {
    code: options.code ?? "EID10",
    type: options.type ?? "PERCENT",
    percent: options.percent === undefined ? 10 : options.percent,
    amountMinor: options.amountMinor ?? null,
    minOrderMinor: options.minOrderMinor ?? 0,
    maxDiscountMinor:
      options.maxDiscountMinor === undefined ? 500 : options.maxDiscountMinor,
    maxRedemptions: options.maxRedemptions === undefined ? 2 : options.maxRedemptions,
    perPhoneLimit: options.perPhoneLimit ?? 1,
    expiresAt: options.expiresAt ?? null,
    isActive: options.isActive ?? true,
  }

  return db.user(fixture.userId, fixture.workspaceId, async (client) => {
    const result = await client.query(
      `insert into public.store_coupons (
         workspace_id, store_id, code, discount_type,
         percent_off, amount_off_minor, min_order_minor, max_discount_minor,
         max_redemptions, per_phone_limit, expires_at, is_active, created_by
       )
       values ($1, $2, $3, $4::public.coupon_discount_type, $5, $6, $7, $8,
               $9, $10, $11, $12, $13)
       returning id::text as id`,
      [
        fixture.workspaceId,
        fixture.storeId,
        value.code,
        value.type,
        value.percent,
        value.amountMinor,
        value.minOrderMinor,
        value.maxDiscountMinor,
        value.maxRedemptions,
        value.perPhoneLimit,
        value.expiresAt,
        value.isActive,
        fixture.userId,
      ]
    )
    return (result.rows[0] as { id: string }).id
  })
}

async function createOrder(
  db: IsolationDb,
  fixture: Fixture,
  input: {
    key: string
    couponCode?: string | null
    phone?: string
    quantity?: number
  }
) {
  return attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `select * from public.create_order($1, $2, $3::jsonb, $4, $5, $6)`,
        [
          fixture.storeId,
          input.quantity ?? 1,
          JSON.stringify({
            email: `shopper-${input.key}@example.com`,
            name: "Test Shopper",
            phone: input.phone ?? "01712345678",
            notes: "",
            consent: {},
          }),
          null,
          input.key,
          input.couponCode ?? null,
        ]
      )
      return result.rows[0] as {
        id: string
        total_minor: number
        subtotal_minor: number
        discount_minor: number
        coupon_id: string | null
        coupon_code: string | null
      }
    })
  )
}

async function redemptionCount(db: IsolationDb, couponId: string): Promise<number> {
  return db.service(async (client) => {
    const result = await client.query(
      "select count(*)::int as count from public.coupon_redemptions where coupon_id = $1",
      [couponId]
    )
    return (result.rows[0] as { count: number }).count
  })
}

withIsolationDb(async (db) => {
  const owner = await createFixture(db, "owner")
  const outsider = await createFixture(db, "outsider")
  const staff = await seedUser(db, {
    email: "offers-staff@example.com",
    fullName: "Staff Tester",
  })
  await addMembership(db, {
    workspaceId: owner.workspaceId,
    userId: staff.id,
    role: "STAFF",
  })

  // -------------------------------------------------------------------------
  // Coupon CRUD authorization and tenant scoping
  // -------------------------------------------------------------------------

  const staffInsert = await expectCode(
    () =>
      db.user(staff.id, owner.workspaceId, async (client) => {
        await client.query(
          `insert into public.store_coupons
             (workspace_id, store_id, code, discount_type, percent_off)
           values ($1, $2, 'STAFF1', 'PERCENT', 10)`,
          [owner.workspaceId, owner.storeId]
        )
      }),
    "42501"
  )
  check("STAFF cannot create a coupon", staffInsert.ok, staffInsert.error)

  const crossTenantInsert = await expectCode(
    () =>
      db.user(outsider.userId, outsider.workspaceId, async (client) => {
        await client.query(
          `insert into public.store_coupons
             (workspace_id, store_id, code, discount_type, percent_off)
           values ($1, $2, 'CROSS1', 'PERCENT', 10)`,
          [outsider.workspaceId, owner.storeId]
        )
      }),
    "42501"
  )
  check(
    "a coupon cannot reference another workspace's store",
    crossTenantInsert.ok,
    crossTenantInsert.error
  )

  const percentCouponId = await createCoupon(db, owner)

  const couponRow = await db.service(async (client) => {
    const result = await client.query(
      "select code, discount_type::text as discount_type, percent_off, max_discount_minor from public.store_coupons where id = $1",
      [percentCouponId]
    )
    return result.rows[0] as {
      code: string
      discount_type: string
      percent_off: number
      max_discount_minor: number
    }
  })
  check(
    "an owner creates a percent coupon in BDT",
    couponRow.code === "EID10" &&
      couponRow.discount_type === "PERCENT" &&
      couponRow.percent_off === 10 &&
      couponRow.max_discount_minor === 500,
    couponRow
  )

  const duplicateCode = await expectCode(
    () => createCoupon(db, owner, { code: "EID10" }),
    "23505"
  )
  check("coupon codes are unique per store", duplicateCode.ok, duplicateCode.error)

  const outsiderSeesCoupon = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select id from public.store_coupons where id = $1",
        [percentCouponId]
      )
      return result.rows.length
    }
  )
  check("another workspace cannot read the coupon", outsiderSeesCoupon === 0)

  const staffToggle = await db.user(staff.id, owner.workspaceId, async (client) => {
    const result = await client.query(
      "update public.store_coupons set is_active = false where id = $1",
      [percentCouponId]
    )
    return result.rowCount
  })
  check("STAFF cannot toggle a coupon", staffToggle === 0, staffToggle)

  // -------------------------------------------------------------------------
  // Coupon redemption math and limits
  // -------------------------------------------------------------------------

  const first = await createOrder(db, owner, {
    key: "coupon-order-1",
    couponCode: "eid10",
  })
  check(
    "a percent coupon applies its cap and is case-insensitive",
    first.ok &&
      first.value.subtotal_minor === 10000 &&
      first.value.discount_minor === 500 &&
      first.value.total_minor === 9500 &&
      first.value.coupon_code === "EID10",
    first
  )
  if (!first.ok) return

  const redemption = await db.service(async (client) => {
    const result = await client.query(
      "select customer_phone, discount_minor, order_id::text as order_id from public.coupon_redemptions where coupon_id = $1",
      [percentCouponId]
    )
    return result.rows as {
      customer_phone: string
      discount_minor: number
      order_id: string
    }[]
  })
  check(
    "the redemption records the normalised phone and discount",
    redemption.length === 1 &&
      redemption[0]!.customer_phone === "+8801712345678" &&
      redemption[0]!.discount_minor === 500 &&
      redemption[0]!.order_id === first.value.id,
    redemption
  )

  const replay = await createOrder(db, owner, {
    key: "coupon-order-1",
    couponCode: "EID10",
  })
  check(
    "replaying the same idempotency key returns the order without a second redemption",
    replay.ok &&
      replay.value.id === first.value.id &&
      (await redemptionCount(db, percentCouponId)) === 1,
    replay
  )

  const samePhone = await createOrder(db, owner, {
    key: "coupon-order-2",
    couponCode: "EID10",
    phone: "01712345678",
  })
  check(
    "the per-phone limit rejects a second use with the same number",
    !samePhone.ok && samePhone.code === "P0035",
    samePhone
  )

  const secondPhone = await createOrder(db, owner, {
    key: "coupon-order-3",
    couponCode: "EID10",
    phone: "01812345678",
  })
  check("a different phone can redeem the second use", secondPhone.ok, secondPhone)

  const thirdPhone = await createOrder(db, owner, {
    key: "coupon-order-4",
    couponCode: "EID10",
    phone: "01912345678",
  })
  check(
    "the total usage limit rejects a redemption past the cap",
    !thirdPhone.ok && thirdPhone.code === "P0034" && (await redemptionCount(db, percentCouponId)) === 2,
    thirdPhone
  )

  const fixedCouponId = await createCoupon(db, owner, {
    code: "FLAT250",
    type: "FIXED",
    percent: null,
    amountMinor: 2500,
    minOrderMinor: 5000,
    maxDiscountMinor: null,
    maxRedemptions: null,
    perPhoneLimit: 1,
  })
  const fixedOrder = await createOrder(db, owner, {
    key: "coupon-fixed-1",
    couponCode: "FLAT250",
    phone: "01712345678",
  })
  check(
    "a fixed coupon subtracts its BDT amount",
    fixedOrder.ok &&
      fixedOrder.value.discount_minor === 2500 &&
      fixedOrder.value.total_minor === 7500 &&
      (await redemptionCount(db, fixedCouponId)) === 1,
    fixedOrder
  )

  const bigFixedId = await createCoupon(db, owner, {
    code: "BIGFIX",
    type: "FIXED",
    percent: null,
    amountMinor: 20000,
    minOrderMinor: 0,
    maxDiscountMinor: null,
    maxRedemptions: null,
    perPhoneLimit: 1,
  })
  const bigFixedOrder = await createOrder(db, owner, {
    key: "coupon-bigfixed",
    couponCode: "BIGFIX",
    phone: "01712345678",
  })
  check(
    "a fixed discount cannot push the total below zero",
    bigFixedOrder.ok &&
      bigFixedOrder.value.discount_minor === 10000 &&
      bigFixedOrder.value.total_minor === 0 &&
      (await redemptionCount(db, bigFixedId)) === 1,
    bigFixedOrder
  )

  const minOrderCoupon = await createCoupon(db, owner, {
    code: "MIN20K",
    minOrderMinor: 20000,
    maxRedemptions: null,
  })
  const belowMinimum = await createOrder(db, owner, {
    key: "coupon-min",
    couponCode: "MIN20K",
  })
  check(
    "a coupon below its minimum order is refused",
    !belowMinimum.ok &&
      belowMinimum.code === "P0033" &&
      (await redemptionCount(db, minOrderCoupon)) === 0,
    belowMinimum
  )

  const expiredId = await createCoupon(db, owner, {
    code: "OLD1",
    expiresAt: new Date(Date.now() - 3600_000).toISOString(),
    maxRedemptions: null,
  })
  const expiredOrder = await createOrder(db, owner, {
    key: "coupon-expired",
    couponCode: "OLD1",
  })
  check(
    "an expired coupon is refused at checkout",
    !expiredOrder.ok &&
      expiredOrder.code === "P0032" &&
      (await redemptionCount(db, expiredId)) === 0,
    expiredOrder
  )

  const inactiveId = await createCoupon(db, owner, {
    code: "PAUSED1",
    isActive: false,
    maxRedemptions: null,
  })
  const inactiveOrder = await createOrder(db, owner, {
    key: "coupon-inactive",
    couponCode: "PAUSED1",
  })
  check(
    "an inactive coupon is refused at checkout",
    !inactiveOrder.ok &&
      inactiveOrder.code === "P0031" &&
      (await redemptionCount(db, inactiveId)) === 0,
    inactiveOrder
  )

  const unknownOrder = await createOrder(db, owner, {
    key: "coupon-unknown",
    couponCode: "NOPE",
  })
  check(
    "an unknown coupon code is refused",
    !unknownOrder.ok && unknownOrder.code === "P0030",
    unknownOrder
  )

  const noPhoneCouponId = await createCoupon(db, owner, {
    code: "NEEDPHONE",
    maxRedemptions: null,
    perPhoneLimit: 1,
  })
  const noPhoneOrder = await createOrder(db, owner, {
    key: "coupon-nophone",
    couponCode: "NEEDPHONE",
    phone: "",
  })
  check(
    "a coupon without a phone number is refused",
    !noPhoneOrder.ok &&
      noPhoneOrder.code === "P0036" &&
      (await redemptionCount(db, noPhoneCouponId)) === 0,
    noPhoneOrder
  )

  const foreignPhoneOrder = await createOrder(db, owner, {
    key: "coupon-foreign-phone",
    couponCode: "NEEDPHONE",
    phone: "+15550000000",
  })
  check(
    "a coupon with a non-BD phone is refused",
    !foreignPhoneOrder.ok && foreignPhoneOrder.code === "P0036",
    foreignPhoneOrder
  )

  // A failed coupon must give its reserved order slot back.
  const usage = await db.service(async (client) => {
    const result = await client.query(
      "select used::text as used, reserved::text as reserved from public.get_usage($1, 'orders.monthly')",
      [owner.workspaceId]
    )
    const row = result.rows[0] as { used: string; reserved: string } | undefined
    return { used: Number(row?.used ?? 0), reserved: Number(row?.reserved ?? 0) }
  })
  const successfulOrders = 4 // percent (2) + fixed + oversized fixed
  check(
    "only successful orders hold usage slots after coupon refusals",
    usage.reserved === successfulOrders,
    { usage, successfulOrders }
  )

  // -------------------------------------------------------------------------
  // Race: two concurrent checkouts for a single-use coupon
  // -------------------------------------------------------------------------

  const raceCouponId = await createCoupon(db, owner, {
    code: "RACE1",
    maxRedemptions: 1,
    perPhoneLimit: 5,
    maxDiscountMinor: null,
  })

  // PGlite runs on one connection, so overlapping actor transactions cannot
  // model two backends; create_order serialises real concurrency with
  // `select ... for update` on the coupon row. These two attempts still prove
  // the check-then-insert window is closed: the first commits a redemption and
  // the second is refused by the usage count.
  const raceA = await createOrder(db, owner, {
    key: "coupon-race-a",
    couponCode: "RACE1",
    phone: "01712345678",
  })
  const raceB = await createOrder(db, owner, {
    key: "coupon-race-b",
    couponCode: "RACE1",
    phone: "01812345678",
  })

  check(
    "a single-use coupon is redeemed once and the next attempt is refused",
    raceA.ok && !raceB.ok && raceB.code === "P0034",
    { raceA, raceB }
  )
  check(
    "exactly one redemption row exists after the race",
    (await redemptionCount(db, raceCouponId)) === 1
  )

  const duplicateRedemption = await expectCode(
    () =>
      db.service(async (client) => {
        const orderId = await client.query(
          "select id::text as id from public.coupon_redemptions where coupon_id = $1 limit 1",
          [raceCouponId]
        )
        const id = (orderId.rows[0] as { id: string }).id
        const orderRef = await client.query(
          "select order_id::text as order_id from public.coupon_redemptions where id = $1",
          [id]
        )
        await client.query(
          `insert into public.coupon_redemptions
             (workspace_id, store_id, coupon_id, order_id, customer_phone, discount_minor)
           values ($1, $2, $3, $4, '+8801712345678', 100)`,
          [
            owner.workspaceId,
            owner.storeId,
            raceCouponId,
            (orderRef.rows[0] as { order_id: string }).order_id,
          ]
        )
      }),
    "23505"
  )
  check(
    "the unique constraint blocks a duplicate redemption for one order",
    duplicateRedemption.ok,
    duplicateRedemption.error
  )

  // -------------------------------------------------------------------------
  // Incomplete orders: capture, dedupe and isolation
  // -------------------------------------------------------------------------

  const capture = async (fixture: Fixture, name: string, phone: string, quantity = 1) =>
    db.service((client) =>
      recordIncompleteOrderFromDb(asQueryClient(client), {
        workspaceId: fixture.workspaceId,
        storeId: fixture.storeId,
        name,
        phone,
        variantId: null,
        quantity,
      })
    )

  const leadOne = await capture(owner, "Rahim", "+8801712345678", 1)
  check("a valid lead is captured", leadOne !== null, leadOne)

  const leadAgain = await capture(owner, "Rahim Updated", "+8801712345678", 2)
  check(
    "capturing the same phone on the same store/day updates one row",
    leadAgain !== null &&
      leadOne !== null &&
      leadAgain.id === leadOne.id &&
      (await db.service(async (client) => {
        const result = await client.query(
          "select count(*)::int as count, max(name) as name, max(quantity) as quantity from public.incomplete_orders where workspace_id = $1",
          [owner.workspaceId]
        )
        const row = result.rows[0] as { count: number; name: string; quantity: number }
        return row.count === 1 && row.name === "Rahim Updated" && row.quantity === 2
      })),
    leadAgain
  )

  const leadTwo = await capture(owner, "Karim", "+8801812345678", 1)
  const outsiderLead = await capture(outsider, "Rahim", "+8801712345678", 1)
  check(
    "a lead for a different phone and workspace is separate",
    leadTwo !== null && outsiderLead !== null && leadTwo.id !== leadOne?.id
  )

  const todayInDhaka = await db.service(async (client) => {
    const result = await client.query(
      "select captured_day = ((now() at time zone 'Asia/Dhaka')::date) as same_day from public.incomplete_orders where id = $1",
      [leadOne!.id]
    )
    return (result.rows[0] as { same_day: boolean }).same_day
  })
  check("the dedupe day is the Asia/Dhaka calendar day", todayInDhaka)

  const ownerSees = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "select id::text as id from public.incomplete_orders where workspace_id = $1",
      [owner.workspaceId]
    )
    return result.rows.length
  })
  const outsiderSeesOwner = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select id::text as id from public.incomplete_orders where workspace_id = $1",
        [owner.workspaceId]
      )
      return result.rows.length
    }
  )
  check(
    "incomplete orders are tenant-scoped",
    ownerSees === 2 && outsiderSeesOwner === 0,
    { ownerSees, outsiderSeesOwner }
  )

  const staffUpdate = await db.user(staff.id, owner.workspaceId, async (client) => {
    const result = await client.query(
      "update public.incomplete_orders set status = 'RECOVERED' where id = $1",
      [leadOne!.id]
    )
    return result.rowCount
  })
  check("STAFF cannot mark an incomplete order recovered", staffUpdate === 0, staffUpdate)

  const outsiderUpdate = await db.user(
    outsider.userId,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "update public.incomplete_orders set status = 'RECOVERED' where id = $1",
        [leadOne!.id]
      )
      return result.rowCount
    }
  )
  check("another workspace cannot update a lead", outsiderUpdate === 0, outsiderUpdate)

  const ownerUpdate = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      `update public.incomplete_orders
       set status = 'RECOVERED', recovered_at = now()
       where workspace_id = $1 and id = $2
       returning id`,
      [owner.workspaceId, leadOne!.id]
    )
    return result.rowCount
  })
  check("an owner marks a lead recovered", ownerUpdate === 1, ownerUpdate)

  const userInsert = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query(
          `insert into public.incomplete_orders
             (workspace_id, store_id, name, phone)
           values ($1, $2, 'Forged', '+8801912345678')`,
          [owner.workspaceId, owner.storeId]
        )
      }),
    "42501"
  )
  check(
    "members cannot insert incomplete orders directly",
    userInsert.ok,
    userInsert.error
  )

  const crossStoreCapture = await expectCode(
    () =>
      db.service(async (client) => {
        await client.query(
          `insert into public.incomplete_orders
             (workspace_id, store_id, name, phone)
           values ($1, $2, 'Cross', '+8801912345678')`,
          [owner.workspaceId, outsider.storeId]
        )
      }),
    "42501"
  )
  check(
    "an incomplete order cannot reference another workspace's store",
    crossStoreCapture.ok,
    crossStoreCapture.error
  )

  // -------------------------------------------------------------------------
  // WhatsApp setting and analytics enum
  // -------------------------------------------------------------------------

  const validWhatsapp = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "update public.store_settings set whatsapp_number = '+8801712345678' where store_id = $1",
      [owner.storeId]
    )
    return result.rowCount
  })
  check("an owner can save a WhatsApp number", validWhatsapp === 1, validWhatsapp)

  const invalidWhatsapp = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query(
          "update public.store_settings set whatsapp_number = 'not-a-number' where store_id = $1",
          [owner.storeId]
        )
      }),
    "23514"
  )
  check(
    "the database rejects a non-BD WhatsApp number",
    invalidWhatsapp.ok,
    invalidWhatsapp.error
  )

  const staffWhatsapp = await db.user(staff.id, owner.workspaceId, async (client) => {
    const result = await client.query(
      "update public.store_settings set whatsapp_number = '+8801712345678' where store_id = $1",
      [owner.storeId]
    )
    return result.rowCount
  })
  check("STAFF cannot change store settings", staffWhatsapp === 0, staffWhatsapp)

  const hasWhatsappEvent = await db.scalar<boolean>(
    `select exists (
       select 1
       from pg_catalog.pg_enum e
       join pg_catalog.pg_type t on t.oid = e.enumtypid
       where t.typname = 'storefront_event_name'
         and e.enumlabel = 'WHATSAPP_CLICK'
     ) as present`
  )
  check("the storefront event enum includes WHATSAPP_CLICK", hasWhatsappEvent === true)

  finish("offers")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
