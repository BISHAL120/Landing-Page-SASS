/**
 * Order-ops isolation suite (PGlite + RLS as app_runtime):
 *   * call-confirm workflow + call attempt log + bulk confirm (RBAC/tenant)
 *   * duplicate-order detection with configurable window (not blocked)
 *   * customer phone history aggregation and isolation
 *   * low-stock alert triggers (product, variant, order evaluation)
 *   * blocked phone list enforced inside create_order (P0037)
 *   * own-store-only fraud risk scoring
 *   * printable invoice/label data and tenant scoping
 */
import {
  addBlockedPhoneFromDb,
  bulkConfirmOrdersFromDb,
  getDuplicateFlagForOrderFromDb,
  getDuplicateFlagsForOrdersFromDb,
  getOrderForPrintFromDb,
  getPhoneHistoryFromDb,
  getStorePhoneRiskFromDb,
  isPhoneBlockedFromDb,
  listBlockedPhonesFromDb,
  listConfirmationQueueFromDb,
  listCustomerPhoneHistoriesFromDb,
  listLowStockAlertsFromDb,
  listOrderCallAttemptsFromDb,
  logOrderCallFromDb,
  removeBlockedPhoneFromDb,
  setOrderConfirmationStateFromDb,
  countActiveLowStockAlertsFromDb,
} from "../../lib/orderops/repository.ts"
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
  type Attempt,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

const P1 = "01711111111"
const P2 = "01722222222"
const P3 = "01733333333"
const P4 = "01744444444"
const P5 = "01755555555"
const P6 = "01766666666"
const P7 = "01777777777"
const P8 = "01788888888"
const P9 = "01700000000"

type Fixture = {
  userId: string
  workspaceId: string
  storeId: string
  productId: string
}

type Operator = {
  id: string
  email: string
  fullName: string | null
}

async function createFixture(
  db: IsolationDb,
  name: string
): Promise<Fixture & { user: Operator; email: string }> {
  const user = await seedUser(db, {
    email: `orderops-${name}@example.com`,
    fullName: `${name === "owner" ? "Owner" : name} Tester`,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} OrderOps`,
    slug: `${name}-orderops-workspace`,
    planKey: "STANDARD",
  })
  const store = await createStoreFor(db, {
    userId: user.id,
    workspaceId: workspace.id,
    name: `${name} Store`,
    subdomain: `${name}-orderops`,
    currency: "BDT",
  })

  const productId = await db.service(async (client) => {
    await client.query(
      "update public.stores set status = 'PUBLISHED' where id = $1",
      [store.id]
    )
    const result = await client.query(
      `insert into public.products
         (workspace_id, store_id, title, price_minor, currency, availability,
          track_inventory, stock_quantity, low_stock_threshold)
       values ($1, $2, $3, 10000, 'BDT', 'AVAILABLE', true, 10, 5)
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
    user: { id: user.id, email: user.email, fullName: user.fullName },
    email: user.email,
  }
}

async function addSecondStore(
  db: IsolationDb,
  fixture: Fixture,
  name: string
): Promise<{ storeId: string; productId: string }> {
  const store = await createStoreFor(db, {
    userId: fixture.userId,
    workspaceId: fixture.workspaceId,
    name: `${name} Store`,
    subdomain: `${name}-orderops-second`,
    currency: "BDT",
  })

  const productId = await db.service(async (client) => {
    await client.query(
      "update public.stores set status = 'PUBLISHED' where id = $1",
      [store.id]
    )
    const result = await client.query(
      `insert into public.products
         (workspace_id, store_id, title, price_minor, currency, availability,
          track_inventory, stock_quantity, low_stock_threshold)
       values ($1, $2, $3, 10000, 'BDT', 'AVAILABLE', true, 10, 5)
       returning id::text as id`,
      [fixture.workspaceId, store.id, `${name} Product`]
    )
    return (result.rows[0] as { id: string }).id
  })

  return { storeId: store.id, productId }
}

type CreatedOrder = {
  id: string
  public_id: string
  status: string
  total_minor: number
  confirmation_state: string
}

async function createOrder(
  db: IsolationDb,
  input: {
    storeId: string
    key: string
    phone: string
    quantity?: number
    name?: string
  }
): Promise<Attempt<CreatedOrder>> {
  return attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select * from public.create_order($1, $2, $3::jsonb, null, $4)",
        [
          input.storeId,
          input.quantity ?? 1,
          JSON.stringify({
            email: `shopper-${input.key}@example.com`,
            name: input.name ?? "Test Shopper",
            phone: input.phone,
            notes: "",
            consent: {},
          }),
          input.key,
        ]
      )
      return result.rows[0] as CreatedOrder
    })
  )
}

async function setOrderStatus(
  db: IsolationDb,
  orderId: string,
  status: string,
  paid: boolean
): Promise<void> {
  await db.service(async (client) => {
    await client.query(
      `update public.orders
       set status = $2::public.order_status,
           paid_at = case when $3 then coalesce(paid_at, now()) else null end
       where id = $1`,
      [orderId, status, paid]
    )
  })
}

async function confirmationState(
  db: IsolationDb,
  orderId: string
): Promise<string | undefined> {
  return db.scalar<string>(
    "select confirmation_state::text from public.orders where id = $1",
    [orderId]
  )
}

withIsolationDb(async (db) => {
  const owner = await createFixture(db, "owner")
  const second = await addSecondStore(db, owner, "owner")
  const outsider = await createFixture(db, "outsider")
  const staff = await seedUser(db, {
    email: "orderops-staff@example.com",
    fullName: "Staff Tester",
  })
  await addMembership(db, {
    workspaceId: owner.workspaceId,
    userId: staff.id,
    role: "STAFF",
  })

  const ownerClient = <T>(
    run: (client: ReturnType<typeof asQueryClient>) => Promise<T>
  ) =>
    db.user(owner.userId, owner.workspaceId, (client) =>
      run(asQueryClient(client))
    )
  const staffClient = <T>(
    run: (client: ReturnType<typeof asQueryClient>) => Promise<T>
  ) =>
    db.user(staff.id, owner.workspaceId, (client) =>
      run(asQueryClient(client))
    )
  const outsiderClient = <T>(
    run: (client: ReturnType<typeof asQueryClient>) => Promise<T>
  ) =>
    db.user(outsider.userId, outsider.workspaceId, (client) =>
      run(asQueryClient(client))
    )

  // -------------------------------------------------------------------------
  // 1. Confirmation workflow, call log, bulk confirm, RBAC
  // -------------------------------------------------------------------------

  const confOrder = await createOrder(db, {
    storeId: owner.storeId,
    key: "conf-1",
    phone: P1,
    name: "Call Me",
  })
  if (!confOrder.ok) {
    check("confirmation fixture order is created", false, confOrder)
    return
  }
  const conf = confOrder.value

  check(
    "new orders start in PENDING_CALL",
    (await confirmationState(db, conf.id)) === "PENDING_CALL"
  )

  const pendingQueue = await ownerClient((client) =>
    listConfirmationQueueFromDb(client, owner.workspaceId, "PENDING_CALL")
  )
  check(
    "the dashboard queue filters by confirmation state",
    pendingQueue.some((row) => row.id === conf.id),
    pendingQueue.map((row) => row.id)
  )

  const logged = await ownerClient((client) =>
    logOrderCallFromDb(client, conf.id, "Called twice, no answer", "UNREACHABLE")
  )
  check(
    "a call attempt records who, when and note and transitions state",
    logged.ok &&
      logged.attempt.orderId === conf.id &&
      logged.attempt.callerLabel.includes("Owner") &&
      logged.attempt.note === "Called twice, no answer" &&
      typeof logged.attempt.createdAt === "string" &&
      (await confirmationState(db, conf.id)) === "UNREACHABLE",
    logged
  )

  const unreachableQueue = await ownerClient((client) =>
    listConfirmationQueueFromDb(client, owner.workspaceId, "UNREACHABLE")
  )
  const pendingQueueAfter = await ownerClient((client) =>
    listConfirmationQueueFromDb(client, owner.workspaceId, "PENDING_CALL")
  )
  check(
    "queue reflects the new state",
    unreachableQueue.some((row) => row.id === conf.id) &&
      !pendingQueueAfter.some((row) => row.id === conf.id)
  )

  const attempts = await ownerClient((client) =>
    listOrderCallAttemptsFromDb(client, owner.workspaceId, conf.id)
  )
  const staffAttempts = await staffClient((client) =>
    listOrderCallAttemptsFromDb(client, owner.workspaceId, conf.id)
  )
  const outsiderAttempts = await outsiderClient((client) =>
    listOrderCallAttemptsFromDb(client, owner.workspaceId, conf.id)
  )
  check(
    "call log is readable by members and hidden from other tenants",
    attempts.length === 1 &&
      attempts[0]?.note === "Called twice, no answer" &&
      staffAttempts.length === 1 &&
      outsiderAttempts.length === 0,
    { attempts, staffAttempts, outsiderAttempts }
  )

  const confirmed = await ownerClient((client) =>
    setOrderConfirmationStateFromDb(client, conf.id, "CONFIRMED", "Customer confirmed")
  )
  check(
    "unreachable can be confirmed with a note",
    confirmed.ok &&
      (await confirmationState(db, conf.id)) === "CONFIRMED" &&
      (await db.scalar<string>("select confirmation_note from public.orders where id = $1", [
        conf.id,
      ])) === "Customer confirmed",
    confirmed
  )

  const invalidTransition = await ownerClient((client) =>
    setOrderConfirmationStateFromDb(client, conf.id, "UNREACHABLE", null)
  )
  check(
    "confirmed cannot move back to unreachable (P0019)",
    !invalidTransition.ok && invalidTransition.code === "P0019",
    invalidTransition
  )

  const directInvalid = await expectCode(
    () =>
      db.service(async (client) => {
        await client.query(
          "update public.orders set confirmation_state = 'UNREACHABLE' where id = $1",
          [conf.id]
        )
      }),
    "P0019"
  )
  check(
    "the orders trigger rejects invalid confirmation transitions even for direct updates",
    directInvalid.ok,
    directInvalid.error
  )

  const staffSet = await staffClient((client) =>
    setOrderConfirmationStateFromDb(client, conf.id, "CANCELLED_BY_CUSTOMER", null)
  )
  const staffLog = await staffClient((client) =>
    logOrderCallFromDb(client, conf.id, "staff call", null)
  )
  const staffBulk = await staffClient((client) =>
    bulkConfirmOrdersFromDb(client, owner.workspaceId, [conf.id], null)
  )
  check(
    "STAFF cannot change confirmations, log calls or bulk confirm",
    !staffSet.ok &&
      staffSet.code === "42501" &&
      !staffLog.ok &&
      staffLog.code === "42501" &&
      !staffBulk.ok &&
      staffBulk.code === "42501",
    { staffSet, staffLog, staffBulk }
  )

  const staffInsertAttempt = await expectCode(
    () =>
      db.user(staff.id, owner.workspaceId, async (client) => {
        await client.query(
          `insert into public.order_call_attempts
             (workspace_id, store_id, order_id, caller_id, caller_label, note)
           values ($1, $2, $3, $4, 'Staff', 'forged')`,
          [owner.workspaceId, owner.storeId, conf.id, staff.id]
        )
      }),
    "42501"
  )
  check(
    "STAFF cannot insert call attempts directly",
    staffInsertAttempt.ok,
    staffInsertAttempt.error
  )

  const crossStoreAttempt = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query(
          `insert into public.order_call_attempts
             (workspace_id, store_id, order_id, caller_id, caller_label, note)
           values ($1, $2, $3, $4, 'Owner', 'wrong store')`,
          [owner.workspaceId, second.storeId, conf.id, owner.userId]
        )
      }),
    "42501"
  )
  check(
    "a call attempt must match the order's store and workspace",
    crossStoreAttempt.ok,
    crossStoreAttempt.error
  )

  // Bulk confirm: two pending + one cancelled + one outsider order.
  const bulkA = await createOrder(db, {
    storeId: owner.storeId,
    key: "bulk-a",
    phone: P1,
  })
  const bulkB = await createOrder(db, {
    storeId: owner.storeId,
    key: "bulk-b",
    phone: P1,
  })
  const bulkC = await createOrder(db, {
    storeId: owner.storeId,
    key: "bulk-c",
    phone: P1,
  })
  const outsiderOrder = await createOrder(db, {
    storeId: outsider.storeId,
    key: "outsider-conf",
    phone: P1,
  })
  if (!bulkA.ok || !bulkB.ok || !bulkC.ok || !outsiderOrder.ok) {
    check("bulk confirm fixtures are created", false, {
      bulkA,
      bulkB,
      bulkC,
      outsiderOrder,
    })
    return
  }

  const cancelOwn = await ownerClient((client) =>
    setOrderConfirmationStateFromDb(
      client,
      bulkC.value.id,
      "CANCELLED_BY_CUSTOMER",
      "Customer cancelled"
    )
  )
  check("pending-call can move to cancelled-by-customer", cancelOwn.ok, cancelOwn)

  const bulk = await ownerClient((client) =>
    bulkConfirmOrdersFromDb(
      client,
      owner.workspaceId,
      [bulkA.value.id, bulkB.value.id, bulkC.value.id, outsiderOrder.value.id],
      "Batch confirmed"
    )
  )
  check(
    "bulk confirm confirms only owned pending/unreachable orders",
    bulk.ok &&
      bulk.confirmed === 2 &&
      (await confirmationState(db, bulkA.value.id)) === "CONFIRMED" &&
      (await confirmationState(db, bulkB.value.id)) === "CONFIRMED" &&
      (await confirmationState(db, bulkC.value.id)) === "CANCELLED_BY_CUSTOMER" &&
      (await confirmationState(db, outsiderOrder.value.id)) === "PENDING_CALL",
    { bulk, bulkC: await confirmationState(db, bulkC.value.id) }
  )

  // -------------------------------------------------------------------------
  // 2. Duplicate-order warnings (never blocked)
  // -------------------------------------------------------------------------

  const dup1 = await createOrder(db, {
    storeId: owner.storeId,
    key: "dup-1",
    phone: P2,
  })
  const dup2 = await createOrder(db, {
    storeId: owner.storeId,
    key: "dup-2",
    phone: P2,
  })
  const dupOtherPhone = await createOrder(db, {
    storeId: owner.storeId,
    key: "dup-phone",
    phone: P3,
  })
  const dupOtherStore = await createOrder(db, {
    storeId: second.storeId,
    key: "dup-store",
    phone: P2,
  })
  if (!dup1.ok || !dup2.ok || !dupOtherPhone.ok || !dupOtherStore.ok) {
    check("duplicate fixture orders are created (not blocked)", false, {
      dup1,
      dup2,
      dupOtherPhone,
      dupOtherStore,
    })
    return
  }

  const dupFlags = await ownerClient((client) =>
    getDuplicateFlagsForOrdersFromDb(client, owner.workspaceId, [
      dup1.value.id,
      dup2.value.id,
      dupOtherPhone.value.id,
      dupOtherStore.value.id,
    ])
  )
  const flag1 = dupFlags[dup1.value.id]
  const flag2 = dupFlags[dup2.value.id]

  check(
    "same phone + store + amount/product within the window is flagged on both orders",
    flag1 !== undefined &&
      flag2 !== undefined &&
      flag1.reasons.includes("SAME_AMOUNT") &&
      flag1.reasons.includes("SAME_PRODUCT") &&
      flag1.matchingOrderIds.includes(dup2.value.id) &&
      flag2.matchingOrderIds.includes(dup1.value.id) &&
      flag1.windowMinutes === 60,
    { flag1, flag2 }
  )
  check(
    "different phone or different store is not flagged",
    dupFlags[dupOtherPhone.value.id] === undefined &&
      dupFlags[dupOtherStore.value.id] === undefined,
    dupFlags
  )
  const singleFlag = await ownerClient((client) =>
    getDuplicateFlagForOrderFromDb(client, owner.workspaceId, dup1.value.id)
  )
  check("single-order duplicate lookup matches the list flag", singleFlag?.orderId === dup1.value.id)

  // Configurable window: shift one order 2 minutes later and shrink to 1 min.
  const win1 = await createOrder(db, {
    storeId: owner.storeId,
    key: "win-1",
    phone: P4,
  })
  const win2 = await createOrder(db, {
    storeId: owner.storeId,
    key: "win-2",
    phone: P4,
  })
  if (!win1.ok || !win2.ok) {
    check("window fixture orders are created", false, { win1, win2 })
    return
  }
  await db.service(async (client) => {
    await client.query(
      "update public.orders set created_at = created_at + interval '2 minutes' where id = $1",
      [win2.value.id]
    )
  })
  const beforeWindowChange = await ownerClient((client) =>
    getDuplicateFlagsForOrdersFromDb(client, owner.workspaceId, [
      win1.value.id,
      win2.value.id,
    ])
  )
  const windowUpdate = await db.user(
    owner.userId,
    owner.workspaceId,
    async (client) => {
      const result = await client.query(
        "update public.store_settings set duplicate_window_minutes = 1 where store_id = $1",
        [owner.storeId]
      )
      return result.rowCount
    }
  )
  const afterWindowChange = await ownerClient((client) =>
    getDuplicateFlagsForOrdersFromDb(client, owner.workspaceId, [
      win1.value.id,
      win2.value.id,
    ])
  )
  check(
    "the duplicate window is configurable per store",
    beforeWindowChange[win1.value.id] !== undefined &&
      windowUpdate === 1 &&
      afterWindowChange[win1.value.id] === undefined,
    { beforeWindowChange, windowUpdate, afterWindowChange }
  )
  await db.user(owner.userId, owner.workspaceId, async (client) => {
    await client.query(
      "update public.store_settings set duplicate_window_minutes = 60 where store_id = $1",
      [owner.storeId]
    )
  })

  const crossTenantFlags = await outsiderClient((client) =>
    getDuplicateFlagsForOrdersFromDb(client, owner.workspaceId, [dup1.value.id])
  )
  check(
    "duplicate flags are tenant-scoped",
    Object.keys(crossTenantFlags).length === 0,
    crossTenantFlags
  )

  // -------------------------------------------------------------------------
  // 3. Customer history by phone
  // -------------------------------------------------------------------------

  const hist1 = await createOrder(db, {
    storeId: owner.storeId,
    key: "hist-1",
    phone: P5,
  })
  const hist2 = await createOrder(db, {
    storeId: owner.storeId,
    key: "hist-2",
    phone: P5,
  })
  const hist3 = await createOrder(db, {
    storeId: owner.storeId,
    key: "hist-3",
    phone: P5,
  })
  const hist4 = await createOrder(db, {
    storeId: owner.storeId,
    key: "hist-4",
    phone: P5,
  })
  const histOutsider = await createOrder(db, {
    storeId: outsider.storeId,
    key: "hist-outsider",
    phone: P5,
  })
  if (!hist1.ok || !hist2.ok || !hist3.ok || !hist4.ok || !histOutsider.ok) {
    check("history fixture orders are created", false, {
      hist1,
      hist2,
      hist3,
      hist4,
      histOutsider,
    })
    return
  }
  await setOrderStatus(db, hist1.value.id, "COMPLETED", true)
  await setOrderStatus(db, hist2.value.id, "REFUNDED", true)
  await setOrderStatus(db, hist4.value.id, "CANCELLED", false)

  const history = await ownerClient((client) =>
    getPhoneHistoryFromDb(client, owner.workspaceId, P5)
  )
  check(
    "phone history aggregates past orders, delivered/returned and total spent",
    history.summary.totalOrders === 4 &&
      history.summary.deliveredCount === 1 &&
      history.summary.returnedCount === 1 &&
      history.summary.totalSpentMinor === 10000 &&
      history.orders.length === 4 &&
      history.orders[0]?.storeName === "owner Store",
    history.summary
  )

  const histories = await ownerClient((client) =>
    listCustomerPhoneHistoriesFromDb(client, owner.workspaceId, [
      P5,
      "not-a-phone",
    ])
  )
  check(
    "customers page batch lookup returns the same phone summary",
    histories["+8801755555555"]?.totalOrders === 4 &&
      histories["+8801755555555"]?.deliveredCount === 1 &&
      histories["+8801755555555"]?.totalSpentMinor === 10000,
    histories
  )

  const outsiderHistory = await outsiderClient((client) =>
    getPhoneHistoryFromDb(client, outsider.workspaceId, P5)
  )
  const crossTenantHistory = await outsiderClient((client) =>
    getPhoneHistoryFromDb(client, owner.workspaceId, P5)
  )
  check(
    "phone history is workspace-scoped",
    outsiderHistory.summary.totalOrders === 1 &&
      crossTenantHistory.summary.totalOrders === 0,
    { outsiderHistory, crossTenantHistory }
  )

  const invalidPhoneHistory = await ownerClient((client) =>
    getPhoneHistoryFromDb(client, owner.workspaceId, "123")
  )
  check(
    "an invalid phone returns empty history",
    invalidPhoneHistory.phone === "" &&
      invalidPhoneHistory.summary.totalOrders === 0
  )

  // -------------------------------------------------------------------------
  // 4. Low-stock alerts
  // -------------------------------------------------------------------------

  const initialAlerts = await ownerClient((client) =>
    listLowStockAlertsFromDb(client, owner.workspaceId, { activeOnly: true })
  )
  check(
    "a product above its threshold has no active alert",
    !initialAlerts.some((alert) => alert.productId === owner.productId),
    initialAlerts
  )

  await db.user(owner.userId, owner.workspaceId, async (client) => {
    await client.query(
      "update public.products set stock_quantity = 5 where id = $1",
      [owner.productId]
    )
  })
  const activeAtThreshold = await ownerClient((client) =>
    listLowStockAlertsFromDb(client, owner.workspaceId, { activeOnly: true })
  )
  const alertAtThreshold = activeAtThreshold.find(
    (alert) => alert.productId === owner.productId
  )
  const activeCount = await ownerClient((client) =>
    countActiveLowStockAlertsFromDb(client, owner.workspaceId)
  )
  check(
    "stock falling to the threshold creates an active in-app alert and badge count",
    alertAtThreshold?.status === "ACTIVE" &&
      alertAtThreshold.stockQuantity === 5 &&
      alertAtThreshold.threshold === 5 &&
      activeCount >= 1,
    { alertAtThreshold, activeCount }
  )

  await db.user(owner.userId, owner.workspaceId, async (client) => {
    await client.query(
      "update public.products set stock_quantity = 9 where id = $1",
      [owner.productId]
    )
  })
  const afterRestock = await ownerClient((client) =>
    listLowStockAlertsFromDb(client, owner.workspaceId, { activeOnly: false })
  )
  const resolvedAlert = afterRestock.find(
    (alert) => alert.productId === owner.productId
  )
  check(
    "stock rising above the threshold resolves the alert",
    resolvedAlert?.status === "RESOLVED" &&
      resolvedAlert.resolvedAt !== null &&
      !(await ownerClient((client) =>
        listLowStockAlertsFromDb(client, owner.workspaceId, { activeOnly: true })
      )).some((alert) => alert.productId === owner.productId),
    resolvedAlert
  )

  await db.user(owner.userId, owner.workspaceId, async (client) => {
    await client.query(
      "update public.products set stock_quantity = 2 where id = $1",
      [owner.productId]
    )
  })
  const reactivated = await ownerClient((client) =>
    listLowStockAlertsFromDb(client, owner.workspaceId, { activeOnly: true })
  )
  check(
    "crossing below the threshold again reactivates the alert",
    reactivated.some(
      (alert) => alert.productId === owner.productId && alert.stockQuantity === 2
    ),
    reactivated
  )

  // Order creation evaluates affected products without changing stock.
  const orderEval = await createOrder(db, {
    storeId: owner.storeId,
    key: "stock-eval",
    phone: P9,
  })
  check(
    "placing an order re-evaluates low stock and still sees the active alert",
    orderEval.ok &&
      (await ownerClient((client) =>
        listLowStockAlertsFromDb(client, owner.workspaceId, { activeOnly: true })
      )).some((alert) => alert.productId === owner.productId),
    orderEval
  )

  // Variants: effective stock is the active variant sum.
  await db.user(owner.userId, owner.workspaceId, async (client) => {
    await client.query(
      "update public.products set stock_quantity = 10 where id = $1",
      [owner.productId]
    )
  })
  const variant = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        `insert into public.product_variants
           (workspace_id, product_id, name, price_minor, stock_quantity, is_active)
         values ($1, $2, 'Small', 10000, 10, true)
         returning id::text as id`,
        [owner.workspaceId, owner.productId]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
  if (!variant.ok) {
    check("variant fixture is created", false, variant)
    return
  }
  await db.service(async (client) => {
    await client.query(
      "update public.product_variants set stock_quantity = 3 where id = $1",
      [variant.value]
    )
  })
  const variantAlert = await ownerClient((client) =>
    listLowStockAlertsFromDb(client, owner.workspaceId, { activeOnly: true })
  )
  check(
    "a variant stock change crossing the product threshold raises the alert",
    variantAlert.some(
      (alert) =>
        alert.productId === owner.productId &&
        alert.status === "ACTIVE" &&
        alert.stockQuantity === 3
    ),
    variantAlert
  )
  // Remove the active variant so later order fixtures use the base product.
  await db.service(async (client) => {
    await client.query("delete from public.product_variants where id = $1", [
      variant.value,
    ])
  })

  const staffInsertAlert = await expectCode(
    () =>
      db.user(staff.id, owner.workspaceId, async (client) => {
        await client.query(
          `insert into public.low_stock_alerts
             (workspace_id, store_id, product_id, stock_quantity, threshold)
           values ($1, $2, $3, 0, 5)`,
          [owner.workspaceId, owner.storeId, owner.productId]
        )
      }),
    "42501"
  )
  check(
    "members cannot forge low-stock alert rows",
    staffInsertAlert.ok,
    staffInsertAlert.error
  )

  const outsiderAlerts = await outsiderClient((client) =>
    listLowStockAlertsFromDb(client, owner.workspaceId, { activeOnly: false })
  )
  check(
    "low-stock alerts are tenant-scoped",
    outsiderAlerts.length === 0,
    outsiderAlerts
  )

  // -------------------------------------------------------------------------
  // 5. Blocked phones enforced at checkout
  // -------------------------------------------------------------------------

  const blocked = await ownerClient((client) =>
    addBlockedPhoneFromDb(client, {
      workspaceId: owner.workspaceId,
      storeId: owner.storeId,
      phone: "+8801766666666",
      reason: "fake COD",
      createdBy: owner.userId,
    })
  )
  check("an owner blocks a phone for a store", blocked.ok, blocked)

  const blockedCheck = await ownerClient((client) =>
    isPhoneBlockedFromDb(client, owner.workspaceId, owner.storeId, P6)
  )
  const blockedOtherStore = await ownerClient((client) =>
    isPhoneBlockedFromDb(client, owner.workspaceId, second.storeId, P6)
  )
  const blockedOtherTenant = await outsiderClient((client) =>
    isPhoneBlockedFromDb(client, outsider.workspaceId, outsider.storeId, P6)
  )
  const staffBlockedList = await staffClient((client) =>
    listBlockedPhonesFromDb(client, owner.workspaceId, owner.storeId)
  )
  const outsiderBlockedList = await outsiderClient((client) =>
    listBlockedPhonesFromDb(client, owner.workspaceId, owner.storeId)
  )
  check(
    "the block list is per store and per tenant",
    blockedCheck === true &&
      blockedOtherStore === false &&
      blockedOtherTenant === false &&
      staffBlockedList.some((entry) => entry.phone === "+8801766666666") &&
      outsiderBlockedList.length === 0,
    { staffBlockedList, outsiderBlockedList }
  )

  const duplicateBlock = await ownerClient((client) =>
    addBlockedPhoneFromDb(client, {
      workspaceId: owner.workspaceId,
      storeId: owner.storeId,
      phone: "+8801766666666",
      reason: null,
      createdBy: owner.userId,
    })
  )
  check(
    "a phone can be blocked only once per store",
    !duplicateBlock.ok && duplicateBlock.code === "23505",
    duplicateBlock
  )

  const staffBlock = await staffClient((client) =>
    addBlockedPhoneFromDb(client, {
      workspaceId: owner.workspaceId,
      storeId: owner.storeId,
      phone: "+8801777777778",
      reason: null,
      createdBy: staff.id,
    })
  )
  check(
    "STAFF cannot add to the block list",
    !staffBlock.ok && staffBlock.code === "42501",
    staffBlock
  )

  const crossTenantBlock = await ownerClient((client) =>
    addBlockedPhoneFromDb(client, {
      workspaceId: owner.workspaceId,
      storeId: outsider.storeId,
      phone: "+8801777777779",
      reason: null,
      createdBy: owner.userId,
    })
  )
  check(
    "a blocked phone cannot reference another workspace's store",
    !crossTenantBlock.ok && crossTenantBlock.code === "42501",
    crossTenantBlock
  )

  const blockedOrder = await createOrder(db, {
    storeId: owner.storeId,
    key: "blocked-checkout",
    phone: P6,
  })
  check(
    "checkout refuses a blocked phone server-side (P0037)",
    !blockedOrder.ok && blockedOrder.code === "P0037",
    blockedOrder
  )

  const blockedOtherStoreOrder = await createOrder(db, {
    storeId: second.storeId,
    key: "blocked-other-store",
    phone: P6,
  })
  check(
    "the same phone is still allowed at a different store",
    blockedOtherStoreOrder.ok,
    blockedOtherStoreOrder
  )

  const blockedRowId = blocked.ok ? blocked.id : ""
  const removed = await ownerClient((client) =>
    removeBlockedPhoneFromDb(
      client,
      owner.workspaceId,
      owner.storeId,
      blockedRowId
    )
  )
  const afterUnblock = await createOrder(db, {
    storeId: owner.storeId,
    key: "unblocked-checkout",
    phone: P6,
  })
  check(
    "unblocking a phone allows checkout again",
    removed.ok && afterUnblock.ok,
    { removed, afterUnblock }
  )

  // -------------------------------------------------------------------------
  // 6. Own-store fraud risk
  // -------------------------------------------------------------------------

  const riskA = await createOrder(db, {
    storeId: owner.storeId,
    key: "risk-a",
    phone: P7,
  })
  const riskB = await createOrder(db, {
    storeId: owner.storeId,
    key: "risk-b",
    phone: P7,
  })
  const riskOtherStore = await createOrder(db, {
    storeId: second.storeId,
    key: "risk-other-store",
    phone: P7,
  })
  if (!riskA.ok || !riskB.ok || !riskOtherStore.ok) {
    check("risk fixture orders are created", false, {
      riskA,
      riskB,
      riskOtherStore,
    })
    return
  }
  await setOrderStatus(db, riskB.value.id, "REFUNDED", true)
  await setOrderStatus(db, riskOtherStore.value.id, "REFUNDED", true)

  await db.service(async (client) => {
    await client.query(
      `insert into public.incomplete_orders
         (workspace_id, store_id, name, phone, captured_day)
       values
         ($1, $2, 'Risk One', '+8801777777777', '2026-01-01'),
         ($1, $2, 'Risk Two', '+8801777777777', '2026-01-02')`,
      [owner.workspaceId, owner.storeId]
    )
  })

  const risk = await ownerClient((client) =>
    getStorePhoneRiskFromDb(client, owner.workspaceId, owner.storeId, P7)
  )
  check(
    "risk uses only this store's history (orders, returns, duplicates, incomplete)",
    risk.totalOrders === 2 &&
      risk.returnedOrders === 1 &&
      risk.duplicateFlags === 2 &&
      risk.incompleteCount === 2 &&
      risk.windowMinutes === 60 &&
      risk.risk.score === 65 &&
      risk.risk.level === "HIGH" &&
      risk.risk.scopeLabel === "Own-store history only" &&
      risk.risk.disclaimer.toLowerCase().includes("no external data"),
    risk
  )

  const riskSecondStore = await ownerClient((client) =>
    getStorePhoneRiskFromDb(client, owner.workspaceId, second.storeId, P7)
  )
  check(
    "another store in the same workspace does not feed this store's risk score",
    riskSecondStore.totalOrders === 1 &&
      riskSecondStore.returnedOrders === 1 &&
      riskSecondStore.duplicateFlags === 0 &&
      riskSecondStore.incompleteCount === 0,
    riskSecondStore
  )

  const riskOutsider = await outsiderClient((client) =>
    getStorePhoneRiskFromDb(client, outsider.workspaceId, outsider.storeId, P7)
  )
  check(
    "another workspace's same-phone history does not leak into risk",
    riskOutsider.totalOrders === 0 && riskOutsider.risk.score === 0,
    riskOutsider
  )

  // -------------------------------------------------------------------------
  // 7. Printable invoice / packing label data
  // -------------------------------------------------------------------------

  await db.user(owner.userId, owner.workspaceId, async (client) => {
    await client.query(
      `update public.store_settings
       set contact_email = 'shop@example.com',
           support_url = 'https://example.com/help',
           branding = '{"primaryColor":"#0f766e"}'::jsonb
       where store_id = $1`,
      [owner.storeId]
    )
  })
  const printOrder = await createOrder(db, {
    storeId: owner.storeId,
    key: "print-1",
    phone: P8,
    name: "Print Shopper",
  })
  if (!printOrder.ok) {
    check("print fixture order is created", false, printOrder)
    return
  }

  const printData = await ownerClient((client) =>
    getOrderForPrintFromDb(client, owner.workspaceId, printOrder.value.id)
  )
  check(
    "print data includes order, items and store branding",
    printData !== null &&
      printData.order.publicId === printOrder.value.public_id &&
      printData.order.confirmationState === "PENDING_CALL" &&
      printData.items.length === 1 &&
      printData.items[0]?.title === "owner Product" &&
      printData.store.name === "owner Store" &&
      printData.store.contactEmail === "shop@example.com" &&
      printData.store.supportUrl === "https://example.com/help",
    printData
  )

  const crossTenantPrint = await outsiderClient((client) =>
    getOrderForPrintFromDb(client, owner.workspaceId, printOrder.value.id)
  )
  check(
    "print data is tenant-scoped",
    crossTenantPrint === null,
    crossTenantPrint
  )

  finish("orderops-isolation")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
