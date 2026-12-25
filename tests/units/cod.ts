/**
 * FEAT-COD: delivery/advance math and the real migration SQL on PGlite.
 *
 * Pure checks cover zone charges, free-delivery thresholds, each advance rule
 * and the pending-vs-verified due math. The PGlite half applies every migration
 * (including db/migrations/0010_cod.sql), then exercises create_cod_order,
 * duplicate TrxID rejection, server-side total recomputation, advance
 * verification RBAC/audit and tenant isolation under the non-owner runtime role.
 *
 *   pnpm test:units
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

import { createChecker } from "../helpers/env.ts"
import {
  computeAdvanceMinor,
  computeCodTotals,
  computeDeliveryChargeMinor,
  type CodPricingSettings,
} from "../../lib/commerce/cod.ts"
import { databaseError } from "../../lib/db/errors.ts"
import type { QueryClient } from "../../lib/db/query.ts"
import { checkoutRequestSchema } from "../../lib/commerce/checkout.ts"
import { createCodOrderFromDb } from "../../lib/commerce/payments.ts"
import {
  getOrderDetailFromDb,
  getStorefrontOrderFromDb,
  listOrdersFromDb,
  updateOrderFulfillmentFromDb,
  verifyCodAdvanceFromDb,
} from "../../lib/commerce/repository.ts"
import { updateStoreSettingsFromDb } from "../../lib/stores/repository.ts"

const { check, finish } = createChecker()

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")

const U1 = "11111111-1111-4111-8111-111111111111"
const U2 = "22222222-2222-4222-8222-222222222222"
const U3 = "33333333-3333-4333-8333-333333333333"
const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const S1 = "d1111111-1111-4111-8111-111111111111"
const S2 = "d2222222-2222-4222-8222-222222222222"
const P1 = "e1111111-1111-4111-8111-111111111111"
const P2 = "e2222222-2222-4222-8222-222222222222"
const M1 = "c1111111-1111-4111-8111-111111111111"
const M2 = "c2222222-2222-4222-8222-222222222222"
const M3 = "c3333333-3333-4333-8333-333333333333"

// ---------------------------------------------------------------------------
// Pure delivery / advance / total math
// ---------------------------------------------------------------------------

const baseSettings: CodPricingSettings = {
  deliveryInsideDhakaMinor: 6000,
  deliveryOutsideDhakaMinor: 12000,
  freeDeliveryThresholdMinor: null,
  advanceType: "NONE",
  advanceFixedMinor: 0,
  advancePercent: 0,
}

check(
  "zone charges pick the inside/outside Dhaka rate",
  computeDeliveryChargeMinor(9500, baseSettings, "INSIDE_DHAKA") === 6000 &&
    computeDeliveryChargeMinor(9500, baseSettings, "OUTSIDE_DHAKA") === 12000
)

check(
  "free-delivery threshold is tested against the product subtotal",
  computeDeliveryChargeMinor(
    19999,
    { ...baseSettings, freeDeliveryThresholdMinor: 20000 },
    "INSIDE_DHAKA"
  ) === 6000 &&
    computeDeliveryChargeMinor(
      20000,
      { ...baseSettings, freeDeliveryThresholdMinor: 20000 },
      "INSIDE_DHAKA"
    ) === 0
)

check(
  "advance rules: none, delivery-charge, fixed and percent floor",
  computeAdvanceMinor(9500, 6000, { ...baseSettings, advanceType: "NONE" }) ===
    0 &&
    computeAdvanceMinor(9500, 6000, {
      ...baseSettings,
      advanceType: "DELIVERY_CHARGE",
    }) === 6000 &&
    computeAdvanceMinor(9500, 6000, {
      ...baseSettings,
      advanceType: "FIXED",
      advanceFixedMinor: 3000,
    }) === 3000 &&
    computeAdvanceMinor(9500, 6000, {
      ...baseSettings,
      advanceType: "FIXED",
      advanceFixedMinor: 999999,
    }) === 15500 &&
    computeAdvanceMinor(9500, 6000, {
      ...baseSettings,
      advanceType: "PERCENT",
      advancePercent: 20,
    }) === 3100
)

const pendingTotals = computeCodTotals({
  unitPriceMinor: 9500,
  quantity: 1,
  zone: "INSIDE_DHAKA",
  settings: {
    ...baseSettings,
    advanceType: "PERCENT",
    advancePercent: 20,
  },
})

const verifiedTotals = computeCodTotals({
  unitPriceMinor: 9500,
  quantity: 1,
  zone: "INSIDE_DHAKA",
  advanceVerified: true,
  settings: {
    ...baseSettings,
    advanceType: "PERCENT",
    advancePercent: 20,
  },
})

check(
  "total = product + delivery - advance; due stays unreduced while advance is pending",
  pendingTotals.subtotalMinor === 9500 &&
    pendingTotals.deliveryChargeMinor === 6000 &&
    pendingTotals.advanceMinor === 3100 &&
    pendingTotals.totalMinor === 12400 &&
    pendingTotals.advanceStatus === "PENDING" &&
    pendingTotals.amountDueMinor === 15500 &&
    verifiedTotals.advanceStatus === "VERIFIED" &&
    verifiedTotals.amountDueMinor === 12400
)

// ---------------------------------------------------------------------------
// Checkout request contract: no client totals, COD details required
// ---------------------------------------------------------------------------

const codRequest = {
  quantity: 1,
  customer: {
    name: "Alice",
    email: "alice@example.bd",
    phone: "01712345678",
    notes: "",
  },
  consent: {},
  paymentMethod: "cod",
  deliveryZone: "INSIDE_DHAKA",
  deliveryAddress: "House 1, Road 2, Dhaka",
  advanceTrxId: "TRX12345",
  advanceSender: "01712345678",
  idempotencyKey: "idem-cod-1",
  // A client-supplied total must be stripped; the server recomputes everything.
  totalMinor: 1,
}

const parsedCod = checkoutRequestSchema.safeParse(codRequest)
check(
  "COD checkout normalises the BD phone and ignores any client-supplied total",
  parsedCod.success &&
    parsedCod.data.customer.phone === "+8801712345678" &&
    parsedCod.data.paymentMethod === "cod" &&
    !("totalMinor" in parsedCod.data),
  parsedCod.success ? parsedCod.data : parsedCod.error.issues
)

const missingCodDetails = checkoutRequestSchema.safeParse({
  ...codRequest,
  customer: { ...codRequest.customer, phone: "" },
  deliveryZone: undefined,
  deliveryAddress: undefined,
})
check(
  "COD checkout requires a BD phone, zone and address",
  !missingCodDetails.success &&
    missingCodDetails.error.issues.some(
      (issue) => issue.path.join(".") === "customer.phone"
    ) &&
    missingCodDetails.error.issues.some(
      (issue) => issue.path.join(".") === "deliveryZone"
    ) &&
    missingCodDetails.error.issues.some(
      (issue) => issue.path.join(".") === "deliveryAddress"
    ),
  missingCodDetails.success ? undefined : missingCodDetails.error.issues
)

// ---------------------------------------------------------------------------
// PGlite: migrations + COD order flows
// ---------------------------------------------------------------------------

type Claims = {
  actor: "user" | "service" | "public"
  userId?: string
  workspaceId?: string
}

const SETTINGS_COLUMNS = {
  cod_enabled: true,
  delivery_inside_dhaka_minor: 6000,
  delivery_outside_dhaka_minor: 12000,
  free_delivery_threshold_minor: null as number | null,
  cod_advance_type: "PERCENT",
  cod_advance_fixed_minor: 0,
  cod_advance_percent: 20,
  cod_bkash_number: "+8801712345678",
  cod_nagad_number: "+8801812345678",
}

async function main(): Promise<void> {
  const db = new PGlite()
  await db.waitReady

  try {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .sort()

    for (const file of files) {
      await db.exec("begin")
      try {
        await db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"))
        await db.exec("commit")
      } catch (error) {
        await db.exec("rollback").catch(() => {})
        throw new Error(
          `${file}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    check(
      "0010_cod.sql applies in filename order with the earlier migrations",
      files.includes("0010_cod.sql") &&
        files.indexOf("0010_cod.sql") > files.indexOf("0006_isolation_hardening.sql"),
      files
    )

    const codColumns = (
      await db.query<{ table_name: string; column_name: string }>(
        `select table_name, column_name from information_schema.columns
         where table_schema = 'public'
           and ((table_name = 'store_settings' and column_name in
                  ('cod_enabled', 'delivery_inside_dhaka_minor',
                   'delivery_outside_dhaka_minor',
                   'free_delivery_threshold_minor', 'cod_advance_type',
                   'cod_advance_fixed_minor', 'cod_advance_percent',
                   'cod_bkash_number', 'cod_nagad_number'))
             or (table_name = 'orders' and column_name in
                  ('payment_method', 'delivery_zone', 'delivery_address',
                   'delivery_charge_minor', 'advance_minor', 'advance_status',
                   'advance_trx_id', 'advance_sender', 'advance_verified_at',
                   'advance_verified_by', 'amount_due_minor')))
         order by table_name, column_name`
      )
    ).rows
    const statusEnum = await db.query<{ enumlabel: string }>(
      `select enumlabel from pg_enum e
       join pg_type t on t.oid = e.enumtypid
       where t.typname = 'order_status' and e.enumlabel = 'PENDING_CONFIRMATION'`
    )
    const codFunctions = (
      await db.query<{ proname: string }>(
        `select proname from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('create_cod_order', 'verify_cod_advance')
         order by proname`
      )
    ).rows.map((row) => row.proname)
    const trxIndex = await db.query<{ indexname: string }>(
      `select indexname from pg_indexes
       where schemaname = 'public' and tablename = 'orders'
         and indexname = 'orders_advance_trx_id_unique'`
    )

    check(
      "COD migration adds store/order columns, enum value, functions and TrxID index",
      codColumns.length === 20 &&
        statusEnum.rows.length === 1 &&
        codFunctions.join(",") === "create_cod_order,verify_cod_advance" &&
        trxIndex.rows.length === 1,
      { codColumns: codColumns.length, codFunctions, trxIndex: trxIndex.rows }
    )

    await db.exec("create role app_runtime nologin")
    await db.exec("grant usage on schema public to app_runtime")
    await db.exec(
      "grant select, insert, update, delete on all tables in schema public to app_runtime"
    )
    await db.exec("grant execute on all functions in schema public to app_runtime")

    const adapter: QueryClient = {
      async query(text, params) {
        const result = await db.query(text, params ?? [])
        return { rows: result.rows }
      },
    }

    const runtimeTransaction = async <T>(
      claims: Claims,
      run: (client: QueryClient) => Promise<T>
    ): Promise<T> => {
      await db.exec("set role app_runtime")
      try {
        await db.exec("begin")
        try {
          await db.query("select set_config($1, $2, true)", [
            "app.actor",
            claims.actor,
          ])
          if (claims.userId !== undefined) {
            await db.query("select set_config($1, $2, true)", [
              "app.user_id",
              claims.userId,
            ])
          }
          if (claims.workspaceId !== undefined) {
            await db.query("select set_config($1, $2, true)", [
              "app.workspace_id",
              claims.workspaceId,
            ])
          }
          const result = await run(adapter)
          await db.exec("commit")
          return result
        } catch (error) {
          await db.exec("rollback").catch(() => {})
          throw error
        }
      } finally {
        await db.exec("reset role")
      }
    }

    const scalar = async <T>(
      sql: string,
      params: unknown[] = []
    ): Promise<T> => {
      const result = await db.query<T>(sql, params)
      const row = result.rows[0] as Record<string, unknown>
      return row[Object.keys(row)[0]] as T
    }

    const expectCode = async (
      run: () => Promise<unknown>,
      expected: string
    ): Promise<boolean> => {
      try {
        await run()
        return false
      } catch (error) {
        return databaseError(error).code === expected
      }
    }

    // --- fixtures --------------------------------------------------------
    await runtimeTransaction({ actor: "service" }, async (client) => {
      await client.query(
        `insert into public.auth_users (id, email, password_hash)
         values ($1, 'one@example.bd', 'hash'),
                ($2, 'two@example.bd', 'hash'),
                ($3, 'staff@example.bd', 'hash')`,
        [U1, U2, U3]
      )
      await client.query(
        `insert into public.profiles (id, email)
         values ($1, 'one@example.bd'), ($2, 'two@example.bd'),
                ($3, 'staff@example.bd')`,
        [U1, U2, U3]
      )
      await client.query(
        `insert into public.workspaces (id, name, slug, created_by)
         values ($1, 'One', 'one', $2), ($3, 'Two', 'two', $4)`,
        [W1, U1, W2, U2]
      )
      await client.query(
        `insert into public.workspace_memberships (id, workspace_id, user_id, role)
         values ($1, $2, $3, 'OWNER'), ($4, $5, $6, 'OWNER'),
                ($7, $2, $8, 'STAFF')`,
        [M1, W1, U1, M2, W2, U2, M3, U3]
      )
      await client.query(
        `insert into public.stores
           (id, workspace_id, name, subdomain, status, currency, created_by)
         values ($1, $2, 'Store One', 'storeone', 'PUBLISHED', 'BDT', $3),
                ($4, $5, 'Store Two', 'storetwo', 'PUBLISHED', 'BDT', $6)`,
        [S1, W1, U1, S2, W2, U2]
      )
      await client.query(
        `insert into public.products
           (id, workspace_id, store_id, title, price_minor, currency,
            availability, track_inventory, stock_quantity, allow_backorder)
         values ($1, $2, $3, 'Shirt', 9500, 'BDT', 'AVAILABLE', true, 5, false),
                ($4, $5, $6, 'Mug', 4500, 'BDT', 'AVAILABLE', false, 0, false)`,
        [P1, W1, S1, P2, W2, S2]
      )
      await client.query(
        `insert into public.store_settings
           (store_id, workspace_id, cod_enabled,
            delivery_inside_dhaka_minor, delivery_outside_dhaka_minor,
            free_delivery_threshold_minor, cod_advance_type,
            cod_advance_fixed_minor, cod_advance_percent,
            cod_bkash_number, cod_nagad_number)
         values ($1, $2, true, 6000, 12000, null, 'PERCENT', 0, 20,
                 '+8801712345678', '+8801812345678'),
                ($3, $4, true, 5000, 8000, null, 'FIXED', 1000, 0,
                 '+8801912345678', null)`,
        [S1, W1, S2, W2]
      )
      await client.query(
        `select public.initialize_workspace_entitlements($1, 'FREE')`,
        [W1]
      )
      await client.query(
        `select public.initialize_workspace_entitlements($1, 'FREE')`,
        [W2]
      )
    })

    // --- store settings save + tenant isolation --------------------------
    const settingsUpdate = await runtimeTransaction(
      { actor: "user", userId: U1, workspaceId: W1 },
      (client) =>
        updateStoreSettingsFromDb(client, {
          workspaceId: W1,
          storeId: S1,
          tagline: null,
          description: null,
          contactEmail: null,
          supportUrl: null,
          seoTitle: null,
          seoDescription: null,
          analyticsConsentMode: "OPTIONAL",
          deliveryInsideDhakaMinor: 6000,
          deliveryOutsideDhakaMinor: 12000,
          freeDeliveryThresholdMinor: null,
          codEnabled: true,
          codAdvanceType: "PERCENT",
          codAdvanceFixedMinor: 0,
          codAdvancePercent: 20,
          codBkashNumber: "+8801712345678",
          codNagadNumber: "+8801812345678",
        })
    )
    const settingsCross = await runtimeTransaction(
      { actor: "user", userId: U2, workspaceId: W2 },
      (client) =>
        updateStoreSettingsFromDb(client, {
          workspaceId: W1,
          storeId: S1,
          tagline: "Hijack",
          description: null,
          contactEmail: null,
          supportUrl: null,
          seoTitle: null,
          seoDescription: null,
          analyticsConsentMode: "OPTIONAL",
          codEnabled: false,
        })
    )
    const savedSettings = (
      await db.query<{ cod_advance_percent: number; cod_enabled: boolean }>(
        `select cod_advance_percent, cod_enabled from public.store_settings where store_id = $1`,
        [S1]
      )
    ).rows[0]
    check(
      "store delivery/COD settings save for the owner and cross-tenant update is denied",
      settingsUpdate.ok === true &&
        settingsCross.ok === false &&
        savedSettings?.cod_enabled === true &&
        savedSettings?.cod_advance_percent === 20,
      { settingsUpdate, settingsCross, savedSettings }
    )

    const setSettings = async (overrides: Partial<typeof SETTINGS_COLUMNS>) => {
      const values = { ...SETTINGS_COLUMNS, ...overrides }
      await runtimeTransaction({ actor: "service", workspaceId: W1 }, (client) =>
        client.query(
          `update public.store_settings
           set cod_enabled = $2,
               delivery_inside_dhaka_minor = $3,
               delivery_outside_dhaka_minor = $4,
               free_delivery_threshold_minor = $5,
               cod_advance_type = $6,
               cod_advance_fixed_minor = $7,
               cod_advance_percent = $8,
               cod_bkash_number = $9,
               cod_nagad_number = $10
           where store_id = $1`,
          [
            S1,
            values.cod_enabled,
            values.delivery_inside_dhaka_minor,
            values.delivery_outside_dhaka_minor,
            values.free_delivery_threshold_minor,
            values.cod_advance_type,
            values.cod_advance_fixed_minor,
            values.cod_advance_percent,
            values.cod_bkash_number,
            values.cod_nagad_number,
          ]
        )
      )
    }

    const customerData = {
      name: "Alice",
      email: "alice@example.bd",
      phone: "+8801712345678",
      notes: "",
      consent: { marketing: true },
    }

    // --- COD order creation + server-side recomputation ------------------
    const first = await runtimeTransaction(
      { actor: "service", workspaceId: W1 },
      (client) =>
        createCodOrderFromDb(client, {
          storeId: S1,
          quantity: 1,
          customerData,
          idempotencyKey: "cod-idem-1",
          deliveryZone: "INSIDE_DHAKA",
          deliveryAddress: "House 1, Road 2, Dhaka",
          advanceTrxId: "8N7A9K2L",
          advanceSender: "01712345678",
        })
    )
    const firstHistory = await scalar<number>(
      `select count(*)::int from public.order_status_history
       where order_id = $1 and to_status::text = 'PENDING_CONFIRMATION'`,
      [first.id]
    )
    const stockAfterFirst = await scalar<number>(
      `select stock_quantity from public.products where id = $1`,
      [P1]
    )
    check(
      "COD order is pending-confirmation with server-recomputed charge/advance/due and stock intact",
      first.status === "PENDING_CONFIRMATION" &&
        first.payment_method === "cod" &&
        first.delivery_zone === "INSIDE_DHAKA" &&
        first.delivery_charge_minor === 6000 &&
        first.advance_minor === 3100 &&
        first.advance_status === "PENDING" &&
        first.total_minor === 12400 &&
        first.amount_due_minor === 15500 &&
        first.currency === "BDT" &&
        firstHistory === 1 &&
        stockAfterFirst === 5,
      { first, firstHistory, stockAfterFirst }
    )

    const firstRow = (
      await db.query<{
        subtotal_minor: number
        delivery_address: string | null
        advance_trx_id: string | null
        advance_sender: string | null
      }>(
        `select subtotal_minor, delivery_address, advance_trx_id, advance_sender
         from public.orders where id = $1`,
        [first.id]
      )
    ).rows[0]
    check(
      "COD order stores subtotal, address and advance reference",
      firstRow?.subtotal_minor === 9500 &&
        firstRow.delivery_address === "House 1, Road 2, Dhaka" &&
        firstRow.advance_trx_id === "8N7A9K2L" &&
        firstRow.advance_sender === "01712345678",
      firstRow
    )

    const replay = await runtimeTransaction(
      { actor: "service", workspaceId: W1 },
      (client) =>
        createCodOrderFromDb(client, {
          storeId: S1,
          quantity: 1,
          customerData,
          idempotencyKey: "cod-idem-1",
          deliveryZone: "INSIDE_DHAKA",
          deliveryAddress: "House 1, Road 2, Dhaka",
          advanceTrxId: "8N7A9K2L",
          advanceSender: "01712345678",
        })
    )
    check(
      "COD checkout replays idempotently on the same key",
      replay.id === first.id && replay.total_minor === first.total_minor,
      replay
    )

    // Duplicate TrxID across orders (case-insensitive, including another tenant).
    const duplicateSameTenant = await expectCode(
      () =>
        runtimeTransaction({ actor: "service", workspaceId: W1 }, (client) =>
          createCodOrderFromDb(client, {
            storeId: S1,
            quantity: 1,
            customerData,
            idempotencyKey: "cod-idem-dup-1",
            deliveryZone: "INSIDE_DHAKA",
            deliveryAddress: "House 2, Dhaka",
            advanceTrxId: "8n7a9k2l",
            advanceSender: "01712345678",
          })
        ),
      "P0025"
    )
    const duplicateCrossTenant = await expectCode(
      () =>
        runtimeTransaction({ actor: "service", workspaceId: W2 }, (client) =>
          createCodOrderFromDb(client, {
            storeId: S2,
            quantity: 1,
            customerData: { ...customerData, email: "bob@example.bd" },
            idempotencyKey: "cod-idem-dup-2",
            deliveryZone: "INSIDE_DHAKA",
            deliveryAddress: "House 3, Chattogram",
            advanceTrxId: "8N7A9K2L",
            advanceSender: "01712345678",
          })
        ),
      "P0025"
    )
    const orderCountAfterDup = await scalar<number>(
      `select count(*)::int from public.orders where idempotency_key in ('cod-idem-dup-1','cod-idem-dup-2')`
    )
    check(
      "reused TrxID is rejected across orders and workspaces without creating a row",
      duplicateSameTenant &&
        duplicateCrossTenant &&
        orderCountAfterDup === 0,
      { duplicateSameTenant, duplicateCrossTenant, orderCountAfterDup }
    )

    // --- advance rule variants + free threshold + missing advance --------
    await setSettings({
      free_delivery_threshold_minor: 15000,
      cod_advance_type: "FIXED",
      cod_advance_fixed_minor: 2000,
      cod_advance_percent: 0,
    })
    const freeDelivery = await runtimeTransaction(
      { actor: "service", workspaceId: W1 },
      (client) =>
        createCodOrderFromDb(client, {
          storeId: S1,
          quantity: 2,
          customerData,
          idempotencyKey: "cod-idem-free",
          deliveryZone: "INSIDE_DHAKA",
          deliveryAddress: "House 4, Dhaka",
          advanceTrxId: "FIXFREE01",
          advanceSender: "01712345678",
        })
    )
    check(
      "free-delivery threshold zeroes delivery; fixed advance applies and due stays pending",
      freeDelivery.delivery_charge_minor === 0 &&
        freeDelivery.advance_minor === 2000 &&
        freeDelivery.total_minor === 17000 &&
        freeDelivery.amount_due_minor === 19000 &&
        freeDelivery.advance_status === "PENDING",
      freeDelivery
    )

    await setSettings({
      free_delivery_threshold_minor: null,
      cod_advance_type: "DELIVERY_CHARGE",
    })
    const deliveryAdvance = await runtimeTransaction(
      { actor: "service", workspaceId: W1 },
      (client) =>
        createCodOrderFromDb(client, {
          storeId: S1,
          quantity: 1,
          customerData,
          idempotencyKey: "cod-idem-delivery",
          deliveryZone: "OUTSIDE_DHAKA",
          deliveryAddress: "House 5, Sylhet",
          advanceTrxId: "DELADVAN01",
          advanceSender: "01712345678",
        })
    )
    check(
      "outside-Dhaka charge applies and delivery-charge advance equals it",
      deliveryAdvance.delivery_zone === "OUTSIDE_DHAKA" &&
        deliveryAdvance.delivery_charge_minor === 12000 &&
        deliveryAdvance.advance_minor === 12000 &&
        deliveryAdvance.total_minor === 9500 &&
        deliveryAdvance.amount_due_minor === 21500,
      deliveryAdvance
    )

    const missingAdvanceRef = await expectCode(
      () =>
        runtimeTransaction({ actor: "service", workspaceId: W1 }, (client) =>
          createCodOrderFromDb(client, {
            storeId: S1,
            quantity: 1,
            customerData,
            idempotencyKey: "cod-idem-nosender",
            deliveryZone: "INSIDE_DHAKA",
            deliveryAddress: "House 6, Dhaka",
          })
        ),
      "P0026"
    )

    await setSettings({ cod_enabled: false })
    const codDisabled = await expectCode(
      () =>
        runtimeTransaction({ actor: "service", workspaceId: W1 }, (client) =>
          createCodOrderFromDb(client, {
            storeId: S1,
            quantity: 1,
            customerData,
            idempotencyKey: "cod-idem-disabled",
            deliveryZone: "INSIDE_DHAKA",
            deliveryAddress: "House 7, Dhaka",
          })
        ),
      "P0024"
    )
    check(
      "missing advance reference (P0026) and disabled COD (P0024) are refused",
      missingAdvanceRef && codDisabled,
      { missingAdvanceRef, codDisabled }
    )

    await setSettings({
      cod_enabled: true,
      cod_advance_type: "FIXED",
      cod_advance_fixed_minor: 1000,
      free_delivery_threshold_minor: null,
    })

    const soldOut = await expectCode(
      () =>
        runtimeTransaction({ actor: "service", workspaceId: W1 }, (client) =>
          createCodOrderFromDb(client, {
            storeId: S1,
            quantity: 6,
            customerData,
            idempotencyKey: "cod-idem-soldout",
            deliveryZone: "INSIDE_DHAKA",
            deliveryAddress: "House 8, Dhaka",
            advanceTrxId: "SOLD0001",
            advanceSender: "01712345678",
          })
        ),
      "P0014"
    )
    check(
      "COD enforces the same tracked-stock availability as online checkout",
      soldOut
    )

    // --- advance verification: RBAC, tenant scope and audit --------------
    await setSettings({
      cod_enabled: true,
      cod_advance_type: "PERCENT",
      cod_advance_percent: 20,
      cod_advance_fixed_minor: 0,
    })
    const forVerify = await runtimeTransaction(
      { actor: "service", workspaceId: W1 },
      (client) =>
        createCodOrderFromDb(client, {
          storeId: S1,
          quantity: 1,
          customerData,
          idempotencyKey: "cod-idem-verify",
          deliveryZone: "INSIDE_DHAKA",
          deliveryAddress: "House 9, Dhaka",
          advanceTrxId: "VERIFYTRX1",
          advanceSender: "01712345678",
        })
    )

    const staffVerify = await runtimeTransaction(
      { actor: "user", userId: U3, workspaceId: W1 },
      (client) => verifyCodAdvanceFromDb(client, W1, forVerify.id)
    )
    const crossVerify = await runtimeTransaction(
      { actor: "user", userId: U2, workspaceId: W2 },
      (client) => verifyCodAdvanceFromDb(client, W2, forVerify.id)
    )
    const crossRpc = await expectCode(
      () =>
        runtimeTransaction(
          { actor: "user", userId: U2, workspaceId: W2 },
          (client) =>
            client.query("select * from public.verify_cod_advance($1)", [
              forVerify.id,
            ])
        ),
      "42501"
    )
    const stillPending = (
      await db.query<{ advance_status: string; amount_due_minor: number }>(
        `select advance_status, amount_due_minor from public.orders where id = $1`,
        [forVerify.id]
      )
    ).rows[0]
    check(
      "advance verification denies STAFF and another workspace, leaving due unchanged",
      staffVerify.ok === false &&
        staffVerify.code === "42501" &&
        crossVerify.ok === false &&
        crossVerify.code === "42501" &&
        crossRpc &&
        stillPending?.advance_status === "PENDING" &&
        stillPending.amount_due_minor === 15500,
      { staffVerify, crossVerify, crossRpc, stillPending }
    )

    const ownerVerify = await runtimeTransaction(
      { actor: "user", userId: U1, workspaceId: W1 },
      (client) => verifyCodAdvanceFromDb(client, W1, forVerify.id)
    )
    const verifiedRow = (
      await db.query<{
        advance_status: string
        amount_due_minor: number
        total_minor: number
        advance_verified_at: Date | null
        advance_verified_by: string | null
      }>(
        `select advance_status, amount_due_minor, total_minor,
                advance_verified_at, advance_verified_by
         from public.orders where id = $1`,
        [forVerify.id]
      )
    ).rows[0]
    const verifyAudit = (
      await db.query<{
        actor_id: string | null
        actor_email: string | null
        action: string
        target_id: string | null
        details: Record<string, unknown>
      }>(
        `select actor_id, actor_email, action, target_id, details
         from public.platform_audit_log
         where action = 'order.cod_advance_verified' and target_id = $1`,
        [forVerify.id]
      )
    ).rows
    const secondVerify = await runtimeTransaction(
      { actor: "user", userId: U1, workspaceId: W1 },
      (client) => verifyCodAdvanceFromDb(client, W1, forVerify.id)
    )
    check(
      "owner verifies once, due drops to total, and verification is audited and not repeatable",
      ownerVerify.ok === true &&
        verifiedRow?.advance_status === "VERIFIED" &&
        verifiedRow.amount_due_minor === 12400 &&
        verifiedRow.amount_due_minor === verifiedRow.total_minor &&
        verifiedRow.advance_verified_by === U1 &&
        verifiedRow.advance_verified_at !== null &&
        verifyAudit.length === 1 &&
        verifyAudit[0]?.actor_id === U1 &&
        verifyAudit[0]?.actor_email === "one@example.bd" &&
        verifyAudit[0]?.details.trxId === "VERIFYTRX1" &&
        verifyAudit[0]?.details.amountDueMinor === 12400 &&
        secondVerify.ok === false &&
        secondVerify.code === "P0019",
      { ownerVerify, verifiedRow, verifyAudit, secondVerify }
    )

    const confirmed = await runtimeTransaction(
      { actor: "user", userId: U1, workspaceId: W1 },
      (client) =>
        updateOrderFulfillmentFromDb(
          client,
          W1,
          forVerify.id,
          "PROCESSING",
          "confirmed for delivery"
        )
    )
    const confirmedRow = (
      await db.query<{ status: string; paid_at: Date | null }>(
        `select status::text as status, paid_at from public.orders where id = $1`,
        [forVerify.id]
      )
    ).rows[0]
    const reservationState = await scalar<string>(
      `select state::text from public.usage_reservations
       where resource_id = $1`,
      [forVerify.id]
    )
    check(
      "a confirmed COD order can move to processing once its advance is verified",
      confirmed.ok === true &&
        confirmedRow?.status === "PROCESSING" &&
        confirmedRow.paid_at !== null &&
        reservationState === "COMMITTED",
      { confirmed, confirmedRow, reservationState }
    )

    // --- tenant isolation and COD fields on read paths -------------------
    const w1Orders = await runtimeTransaction(
      { actor: "user", userId: U1, workspaceId: W1 },
      (client) => listOrdersFromDb(client, W1)
    )
    const w2OrdersCross = await runtimeTransaction(
      { actor: "user", userId: U2, workspaceId: W2 },
      (client) => listOrdersFromDb(client, W1)
    )
    const detail = await runtimeTransaction(
      { actor: "user", userId: U1, workspaceId: W1 },
      (client) => getOrderDetailFromDb(client, W1, forVerify.id)
    )
    const detailCross = await runtimeTransaction(
      { actor: "user", userId: U2, workspaceId: W2 },
      (client) => getOrderDetailFromDb(client, W2, forVerify.id)
    )
    const storefrontView = await runtimeTransaction(
      { actor: "service" },
      (client) => getStorefrontOrderFromDb(client, S1, forVerify.public_id)
    )
    const storefrontWrongStore = await runtimeTransaction(
      { actor: "service" },
      (client) => getStorefrontOrderFromDb(client, S2, forVerify.public_id)
    )
    const summary = w1Orders.orders.find((order) => order.id === forVerify.id)
    check(
      "order list/detail/storefront show COD due/zone/advance and stay tenant-scoped",
      summary?.paymentMethod === "cod" &&
        summary.deliveryZone === "INSIDE_DHAKA" &&
        summary.advanceStatus === "VERIFIED" &&
        summary.amountDueMinor === 12400 &&
        summary.advanceMinor === 3100 &&
        w2OrdersCross.total === 0 &&
        detail?.order.payment_method === "cod" &&
        detail.order.advance_status === "VERIFIED" &&
        detail.order.delivery_charge_minor === 6000 &&
        detail.order.delivery_address === "House 9, Dhaka" &&
        detail.order.amount_due_minor === 12400 &&
        detailCross === null &&
        storefrontView?.payment_method === "cod" &&
        storefrontView.advance_status === "VERIFIED" &&
        storefrontView.amount_due_minor === 12400 &&
        storefrontWrongStore === null,
      {
        summary,
        w2OrdersCross,
        detail: detail?.order,
        detailCross,
        storefrontView,
        storefrontWrongStore,
      }
    )
  } finally {
    await db.close()
  }

  finish("cod")
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
