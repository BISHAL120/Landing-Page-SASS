/**
 * Phase D premium tenant provisioning against TWO in-memory PGlite instances.
 *
 * PGlite is WASM PostgreSQL 19, not Neon. The Neon API is MOCKED: creating a
 * project returns a fake connection URI mapped to the second PGlite instance.
 * This proves:
 * - 0004 applies (registry columns + provisioning_jobs service-only RLS)
 * - tenant migrations create only the business tables (no auth/control tables)
 * - upgrade provision copies all business rows in FK order, verifies counts/hashes,
 *   encrypts the connection string at rest, and flips routing to dedicated
 * - tenant data isolation: W1's tenant DB has zero W2 rows; shared copy kept
 * - routing resolves W1 to the tenant pool, W2/unknown to shared, never a wrong pool
 * - admin reads/retry work and never expose the connection string
 * - downgrade reverse-copies + verifies, flips routing back, retains the premium DB
 *   without deleting; explicit delete only after retention
 *
 *   pnpm check:premium:apply
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

import { DatabaseGuardError } from "../lib/db/errors.ts"
import { queryOne, type QueryClient } from "../lib/db/query.ts"
import {
  getTenantDetailFromDb,
  listTenantsFromDb,
  retryProvisioningJobFromDb,
} from "../lib/admin/repository.ts"
import {
  BUSINESS_TABLES,
  BUSINESS_TABLE_NAMES,
} from "../lib/tenancy/business-tables.ts"
import { verifyBusinessCopy } from "../lib/tenancy/business-data.ts"
import {
  decryptTenantConnectionString,
} from "../lib/tenancy/connection-crypto.ts"
import type {
  NeonProject,
  NeonProvisioningApi,
} from "../lib/tenancy/neon-api.ts"
import {
  createSqlProvisioningRepository,
} from "../lib/tenancy/provisioning-repository.ts"
import {
  deleteRetainedTenantDatabase,
  downgradePremiumTenant,
  exportTenantBusinessData,
  provisionPremiumTenant,
  type OpenTenantConnection,
  type ProvisioningDeps,
} from "../lib/tenancy/provisioning.ts"
import { createTenantRouter } from "../lib/tenancy/routing.ts"
import {
  loadTenantMigrationFiles,
  runTenantMigrations,
} from "../lib/tenancy/tenant-migrations.ts"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")
const TEST_KEY = Buffer.alloc(32, 9).toString("base64")
const TENANT_URI = "postgresql://tenant:secret@mock-tenant.neon.tech/neondb"

let failures = 0

function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`ok    ${label}`)
  } else {
    failures += 1
    console.error(
      `FAIL  ${label}${detail === undefined ? "" : ` - ${JSON.stringify(detail)}`}`
    )
  }
}

const U1 = "11111111-1111-4111-8111-111111111111"
const U2 = "22222222-2222-4222-8222-222222222222"
const U3 = "33333333-3333-4333-8333-333333333333"
const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

type Claims = {
  actor: "user" | "service" | "public"
  userId?: string
  workspaceId?: string
}

const IDENT = /^[a-z_][a-z0-9_]*$/

function adapterFor(db: PGlite): QueryClient {
  return {
    async query(text, params) {
      if (!params || params.length === 0) {
        const results = await db.exec(text)
        const last = Array.isArray(results)
          ? results[results.length - 1]
          : results
        return {
          rows: ((last as { rows?: unknown[] } | undefined)?.rows ?? []) as unknown[],
          rowCount: (last as { affectedRows?: number } | undefined)?.affectedRows ?? 0,
        }
      }
      const result = await db.query(text, params)
      return {
        rows: result.rows as unknown[],
        rowCount: result.affectedRows ?? 0,
      }
    },
  } as QueryClient
}

async function insertRow(
  client: QueryClient,
  table: string,
  row: Record<string, unknown>
): Promise<void> {
  if (!IDENT.test(table)) throw new Error(`unsafe table ${table}`)
  const columns = Object.keys(row)
  for (const column of columns) {
    if (!IDENT.test(column)) throw new Error(`unsafe column ${column}`)
  }
  const placeholders = columns.map((_, index) => `$${index + 1}`)
  await client.query(
    `insert into public."${table}" (${columns
      .map((column) => `"${column}"`)
      .join(", ")}) values (${placeholders.join(", ")})`,
    columns.map((column) => row[column])
  )
}

function uuid(prefix: string, n: number): string {
  const p = prefix.padStart(8, "0").slice(0, 8)
  return `${p}-0000-4000-8000-${String(n).padStart(12, "0")}`
}

async function seedBusiness(
  client: QueryClient,
  cfg: {
    workspaceId: string
    userId: string
    tag: string
    day: string
    base: number
  }
): Promise<void> {
  const { workspaceId, userId, tag, day, base } = cfg
  const id = (offset: number) => uuid((base + offset).toString(16), base + offset)

  const storeId = id(1)
  const productId = id(2)
  const variantId = id(3)
  const addonId = id(4)
  const imageId = id(5)
  const pageId = id(6)
  const draftId = id(7)
  const revisionId = id(8)
  const publicationId = id(9)
  const customerId = id(10)
  const orderId = id(11)
  const orderItemId = id(12)
  const attemptId = id(13)
  const refundId = id(14)
  const historyId = id(15)
  const domainId = id(16)
  const domainOpId = id(17)
  const integrationId = id(18)
  const convEventId = id(19)
  const convDeliveryId = id(20)
  const storefrontEventId = id(21)
  const courierIntegrationId = id(22)
  const courierConsignmentId = id(23)
  const courierWebhookEventId = id(24)
  const courierAuditEventId = id(25)

  const doc = JSON.stringify({ schemaVersion: 1, sections: [] })

  await insertRow(client, "stores", {
    id: storeId,
    workspace_id: workspaceId,
    name: `Shop ${tag}`,
    subdomain: `shop-${tag}`,
    created_by: userId,
  })
  await insertRow(client, "store_settings", {
    store_id: storeId,
    workspace_id: workspaceId,
    tagline: `Tagline ${tag}`,
  })
  await insertRow(client, "pages", {
    id: pageId,
    workspace_id: workspaceId,
    store_id: storeId,
    key: "main",
  })
  await insertRow(client, "page_drafts", {
    id: draftId,
    workspace_id: workspaceId,
    store_id: storeId,
    page_id: pageId,
    document: doc,
    schema_version: 1,
    revision: 0,
  })
  await insertRow(client, "page_revisions", {
    id: revisionId,
    workspace_id: workspaceId,
    store_id: storeId,
    page_id: pageId,
    document: doc,
    schema_version: 1,
    content_hash: `hash-${tag}-1`,
    source_draft_revision: 0,
    created_by: userId,
  })
  await insertRow(client, "publications", {
    id: publicationId,
    workspace_id: workspaceId,
    store_id: storeId,
    page_id: pageId,
    revision_id: revisionId,
    sequence: 1,
    kind: "PUBLISH",
    published_by: userId,
  })
  await client.query(
    `update public.pages set current_publication_id = $1 where id = $2`,
    [publicationId, pageId]
  )
  await insertRow(client, "products", {
    id: productId,
    workspace_id: workspaceId,
    store_id: storeId,
    title: `Product ${tag}`,
    price_minor: 10000,
    currency: "BDT",
    availability: "AVAILABLE",
    updated_by: userId,
  })
  await insertRow(client, "product_variants", {
    id: variantId,
    workspace_id: workspaceId,
    product_id: productId,
    name: "Default",
    price_minor: 10000,
  })
  await insertRow(client, "product_addons", {
    id: addonId,
    workspace_id: workspaceId,
    product_id: productId,
    name: "Gift wrap",
    price_minor: 500,
  })
  await insertRow(client, "product_images", {
    id: imageId,
    workspace_id: workspaceId,
    product_id: productId,
    storage_path: `media/${tag}/img.png`,
    alt_text: "Image",
    position: 0,
    is_primary: true,
    byte_size: 1234,
  })
  await insertRow(client, "customers", {
    id: customerId,
    workspace_id: workspaceId,
    email: `${tag}@example.bd`,
    name: `Customer ${tag}`,
    phone: "01700000000",
  })
  await insertRow(client, "orders", {
    id: orderId,
    workspace_id: workspaceId,
    store_id: storeId,
    customer_id: customerId,
    status: "PAID",
    currency: "BDT",
    subtotal_minor: 10000,
    total_minor: 10000,
    customer_email: `${tag}@example.bd`,
    customer_name: `Customer ${tag}`,
    paid_at: "2026-12-20T10:00:00.000Z",
    idempotency_key: `order-${tag}`,
    order_sequence: 1,
    period_start: "2026-12-01T00:00:00.000Z",
  })
  await insertRow(client, "order_items", {
    id: orderItemId,
    workspace_id: workspaceId,
    order_id: orderId,
    store_id: storeId,
    product_id: productId,
    variant_id: variantId,
    title: `Item ${tag}`,
    quantity: 1,
    unit_price_minor: 10000,
    line_total_minor: 10000,
    currency: "BDT",
  })
  await insertRow(client, "payment_attempts", {
    id: attemptId,
    workspace_id: workspaceId,
    store_id: storeId,
    order_id: orderId,
    provider_key: "test_gateway",
    provider_reference: `prov-${tag}`,
    status: "SUCCEEDED",
    amount_minor: 10000,
    currency: "BDT",
    idempotency_key: `pay-${tag}`,
  })
  await insertRow(client, "order_refunds", {
    id: refundId,
    workspace_id: workspaceId,
    store_id: storeId,
    order_id: orderId,
    payment_attempt_id: attemptId,
    provider_key: "test_gateway",
    refund_reference: `refund-${tag}`,
    amount_minor: 100,
    currency: "BDT",
    status: "PENDING",
    reason: "test refund",
    previous_order_status: "PAID",
    requested_by: userId,
  })
  await insertRow(client, "order_status_history", {
    id: historyId,
    workspace_id: workspaceId,
    order_id: orderId,
    from_status: "PENDING_PAYMENT",
    to_status: "PAID",
    reason: "paid",
    changed_by: userId,
  })
  await insertRow(client, "store_courier_integrations", {
    id: courierIntegrationId,
    workspace_id: workspaceId,
    store_id: storeId,
    provider: "PATHAO",
    enabled: false,
    api_key_ciphertext: "v1:fixture-api-ciphertext",
    secret_key_ciphertext: "v1:fixture-secret-ciphertext",
    username_ciphertext: "v1:fixture-username-ciphertext",
    password_ciphertext: "v1:fixture-password-ciphertext",
  })
  await insertRow(client, "courier_consignments", {
    id: courierConsignmentId,
    workspace_id: workspaceId,
    store_id: storeId,
    order_id: orderId,
    provider: "STEADFAST",
    status: "BOOKED",
    consignment_id: `cid-${tag}`,
    tracking_code: `trk-${tag}`,
    invoice: `ord-${tag}`,
    cod_amount_minor: 10000,
    attempts: 1,
  })
  await insertRow(client, "courier_webhook_events", {
    id: courierWebhookEventId,
    workspace_id: workspaceId,
    provider: "STEADFAST",
    dedupe_key: `courier-${tag}-0001`,
    consignment_id: `cid-${tag}`,
    tracking_code: `trk-${tag}`,
    provider_status: "in_review",
  })
  await insertRow(client, "courier_audit_events", {
    id: courierAuditEventId,
    workspace_id: workspaceId,
    actor_id: userId,
    action: "courier.booking_started",
    store_id: storeId,
    order_id: orderId,
    consignment_id: courierConsignmentId,
    details: {},
  })
  await insertRow(client, "domains", {
    id: domainId,
    workspace_id: workspaceId,
    store_id: storeId,
    hostname: `shop-${tag}.bikry.store`,
    type: "SUBDOMAIN",
    status: "ACTIVE",
    is_canonical: true,
  })
  await insertRow(client, "domain_operations", {
    id: domainOpId,
    domain_id: domainId,
    workspace_id: workspaceId,
    kind: "PROVISION",
    state: "REQUESTED",
    requested_by: userId,
  })
  await insertRow(client, "store_conversion_integrations", {
    id: integrationId,
    workspace_id: workspaceId,
    store_id: storeId,
    provider: "META",
    enabled: false,
  })
  await insertRow(client, "conversion_events", {
    id: convEventId,
    workspace_id: workspaceId,
    store_id: storeId,
    name: "PURCHASE",
    source: "SERVER",
    event_id: `evt-${tag}-0001`,
    occurred_at: "2026-12-20T10:05:00.000Z",
    value_minor: 10000,
    currency: "BDT",
    order_id: orderId,
  })
  await insertRow(client, "conversion_deliveries", {
    id: convDeliveryId,
    conversion_event_id: convEventId,
    workspace_id: workspaceId,
    store_id: storeId,
    provider: "META",
    status: "PENDING",
  })
  await insertRow(client, "storefront_events", {
    id: storefrontEventId,
    workspace_id: workspaceId,
    store_id: storeId,
    event_name: "PAGE_VIEW",
    occurred_at: "2026-12-20T10:00:00.000Z",
    dedup_key: `dedup-${tag}-0001`,
    visitor_key: `visitor-${tag}`,
    path: "/",
    order_id: orderId,
    product_id: productId,
  })
  await insertRow(client, "report_store_daily", {
    store_id: storeId,
    workspace_id: workspaceId,
    day,
    page_views: 10,
    visitors: 5,
  })
  await insertRow(client, "report_workspace_daily", {
    workspace_id: workspaceId,
    day,
    page_views: 10,
    visitors: 5,
  })
}

async function main(): Promise<void> {
  process.env.TENANT_DB_ENCRYPTION_KEY = TEST_KEY

  const shared = new PGlite()
  const tenant = new PGlite()
  await Promise.all([shared.waitReady, tenant.waitReady])

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8")
    try {
      await shared.exec("begin")
      await shared.exec(sql)
      await shared.exec("commit")
      console.log(`ok    applied ${file}`)
    } catch (error) {
      await shared.exec("rollback").catch(() => {})
      check(
        `apply ${file}`,
        false,
        error instanceof Error ? error.message : String(error)
      )
      await shared.close()
      await tenant.close()
      process.exit(1)
    }
  }

  await shared.exec("create role app_runtime nologin")
  await shared.exec("grant usage on schema public to app_runtime")
  await shared.exec(
    "grant select, insert, update, delete on all tables in schema public to app_runtime"
  )
  await shared.exec("grant execute on all functions in schema public to app_runtime")

  const sharedAdapter = adapterFor(shared)
  const tenantAdapter = adapterFor(tenant)

  const withClaims = async <T>(
    claims: Claims,
    run: (client: QueryClient) => Promise<T>
  ): Promise<T> => {
    await shared.exec("set role app_runtime")
    try {
      await shared.exec("begin")
      try {
        await shared.query("select set_config($1, $2, true)", [
          "app.actor",
          claims.actor,
        ])
        if (claims.userId !== undefined) {
          await shared.query("select set_config($1, $2, true)", [
            "app.user_id",
            claims.userId,
          ])
        }
        if (claims.workspaceId !== undefined) {
          await shared.query("select set_config($1, $2, true)", [
            "app.workspace_id",
            claims.workspaceId,
          ])
        }
        const result = await run(sharedAdapter)
        await shared.exec("commit")
        return result
      } catch (error) {
        await shared.exec("rollback").catch(() => {})
        throw error
      }
    } finally {
      await shared.exec("reset role")
    }
  }

  const withService = <T>(run: (client: QueryClient) => Promise<T>) =>
    withClaims({ actor: "service" }, run)

  const scalar = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await shared.query<T>(sql, params)
    const row = result.rows[0] as Record<string, unknown>
    return row[Object.keys(row)[0]] as T
  }

  // --- fixtures ------------------------------------------------------------
  await withService(async (client) => {
    await client.query(
      `insert into public.auth_users (id, email, password_hash, is_platform_admin)
       values ($1, 'owner1-premium@example.bd', 'hash', false),
              ($2, 'owner2-premium@example.bd', 'hash', false),
              ($3, 'operator-premium@example.bd', 'hash', true)`,
      [U1, U2, U3]
    )
    await client.query(
      `insert into public.profiles (id, email, full_name)
       values ($1, 'owner1-premium@example.bd', 'Owner One'),
              ($2, 'owner2-premium@example.bd', 'Owner Two'),
              ($3, 'operator-premium@example.bd', 'Operator')`,
      [U1, U2, U3]
    )
    await client.query(
      `insert into public.platform_admins (user_id, email, note)
       values ($1, 'operator-premium@example.bd', 'premium apply check')`,
      [U3]
    )
    await client.query(
      `insert into public.workspaces (id, name, slug, created_by)
       values ($1, 'Premium One', 'premium-one', $2),
              ($3, 'Standard Two', 'standard-two', $4)`,
      [W1, U1, W2, U2]
    )
    await client.query(
      `insert into public.workspace_memberships (id, workspace_id, user_id, role)
       values ($1, $2, $3, 'OWNER'), ($4, $5, $6, 'OWNER')`,
      [
        uuid("c1", 1),
        W1,
        U1,
        uuid("c2", 2),
        W2,
        U2,
      ]
    )
    const premiumVersion = (
      await client.query(
        `select pv.id::text as id
         from public.plan_versions pv join public.plans p on p.id = pv.plan_id
         where p.key = 'PREMIUM' and pv.lifecycle = 'PUBLISHED'
         order by pv.version desc limit 1`
      )
    ).rows[0] as { id: string }
    const standardVersion = (
      await client.query(
        `select pv.id::text as id
         from public.plan_versions pv join public.plans p on p.id = pv.plan_id
         where p.key = 'STANDARD' and pv.lifecycle = 'PUBLISHED'
         order by pv.version desc limit 1`
      )
    ).rows[0] as { id: string }
    await client.query(
      `insert into public.subscriptions
         (workspace_id, plan_version_id, status, current_period_start, current_period_end)
       values ($1, $2, 'ACTIVE', '2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'),
              ($3, $4, 'ACTIVE', '2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`,
      [W1, premiumVersion.id, W2, standardVersion.id]
    )
    await client.query(
      `insert into public.tenant_databases (workspace_id, storage_mode, status)
       values ($1, 'SHARED', 'active'), ($2, 'SHARED', 'active')`,
      [W1, W2]
    )

    await seedBusiness(client, {
      workspaceId: W1,
      userId: U1,
      tag: "alpha",
      day: "2026-12-20",
      base: 0x300,
    })
    await seedBusiness(client, {
      workspaceId: W2,
      userId: U2,
      tag: "beta",
      day: "2026-12-20",
      base: 0x400,
    })
  })

  const sharedCounts = await withService(async (client) => {
    const counts: Record<string, number> = {}
    for (const table of BUSINESS_TABLES) {
      const result = await client.query(
        `select count(*)::int as c from public."${table.name}" where workspace_id = $1`,
        [W1]
      )
      counts[table.name] = Number(
        (result.rows[0] as { c: number } | undefined)?.c ?? 0
      )
    }
    return counts
  })
  check(
    "shared fixtures seeded one row in every business table",
    BUSINESS_TABLE_NAMES.every((name) => sharedCounts[name] === 1),
    sharedCounts
  )

  // --- mocked Neon API + PGlite tenant opener -----------------------------
  const neonDeleted: string[] = []
  let neonCreated = 0
  const neon: NeonProvisioningApi = {
    async listProjects(): Promise<NeonProject[]> {
      return []
    },
    async createProject(input) {
      neonCreated += 1
      return {
        project: {
          id: "proj-pglite-1",
          name: input.name,
          region_id: input.regionId ?? "aws-ap-southeast-1",
        },
        connectionUri: TENANT_URI,
        branchId: "br-pglite-1",
        databaseName: "neondb",
        roleName: "neondb_owner",
      }
    },
    async resolveProjectConnection(projectId) {
      return {
        project: {
          id: projectId,
          name: "bikry-tenant",
          region_id: "aws-ap-southeast-1",
        },
        connectionUri: TENANT_URI,
        branchId: "br-pglite-1",
        databaseName: "neondb",
        roleName: "neondb_owner",
      }
    },
    async getProject(projectId) {
      return {
        id: projectId,
        name: "bikry-tenant",
        region_id: "aws-ap-southeast-1",
      }
    },
    async deleteProject(projectId) {
      neonDeleted.push(projectId)
      return true
    },
    async suspendProject() {
      return 1
    },
  }

  const openCalls: Array<{ uri: string; readOnly: boolean }> = []
  const openTenantConnection: OpenTenantConnection = async (uri, options) => {
    openCalls.push({ uri, readOnly: options.readOnly })
    if (uri !== TENANT_URI) {
      throw new Error("unexpected tenant connection string")
    }
    return { client: tenantAdapter, close: async () => {} }
  }

  let currentTime = new Date("2026-12-24T10:00:00.000Z")
  const now = () => new Date(currentTime.getTime())
  const repository = createSqlProvisioningRepository({
    withServiceTransaction: withService,
  })
  const deps: ProvisioningDeps = {
    repository,
    neon,
    withSharedServiceTransaction: withService,
    openTenantConnection,
    now,
  }

  // --- tenant migration runner (directly before provisioning too) ----------
  const migrationFiles = loadTenantMigrationFiles()
  check(
    "tenant migration directory has business schema only (1 file)",
    migrationFiles.length === 1 && migrationFiles[0]?.name === "0001_business_schema.sql",
    migrationFiles.map((file) => file.name)
  )

  // --- upgrade provisioning -------------------------------------------------
  const upgrade = await provisionPremiumTenant({ workspaceId: W1 }, deps)
  const registryRow = await withService((client) =>
    queryOne<{
      storage_mode: string
      status: string
      neon_project_id: string | null
      neon_branch_id: string | null
      region: string | null
      connection_string_encrypted: string | null
      schema_version: number
      provisioned_at: Date | null
    }>(
      client,
      `select storage_mode::text as storage_mode, status, neon_project_id,
              neon_branch_id, region, connection_string_encrypted,
              schema_version, provisioned_at
       from public.tenant_databases where workspace_id = $1`,
      [W1]
    )
  )
  const decryptedStored = registryRow?.connection_string_encrypted
    ? decryptTenantConnectionString(
        registryRow.connection_string_encrypted,
        W1
      )
    : ""
  check(
    "upgrade completes all steps, stores encrypted credentials, and routes W1 to dedicated",
    upgrade.ok &&
      upgrade.outcome === "provisioned" &&
      neonCreated === 1 &&
      registryRow?.storage_mode === "DEDICATED" &&
      registryRow?.status === "active" &&
      registryRow?.region === "aws-ap-southeast-1" &&
      registryRow?.neon_project_id === "proj-pglite-1" &&
      registryRow?.schema_version === 1 &&
      registryRow?.connection_string_encrypted?.startsWith("v1:") === true &&
      !registryRow?.connection_string_encrypted?.includes("secret") &&
      decryptedStored === TENANT_URI,
    { upgrade, registryRow }
  )

  const tenantTables = (
    await tenant.query<{ relname: string }>(
      `select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
       where n.nspname='public' and c.relkind='r' order by relname`
    )
  ).rows.map((row) => row.relname)
  const tenantSchemaFiles = await tenant.query<{ name: string; checksum: string }>(
    "select name, checksum from public.schema_migrations order by name"
  )
  check(
    "tenant DB has all business tables + schema_migrations and no auth/control tables",
    BUSINESS_TABLE_NAMES.every((name) => tenantTables.includes(name)) &&
      tenantTables.includes("schema_migrations") &&
      tenantTables.length === BUSINESS_TABLE_NAMES.length + 1 &&
      ![
        "auth_users",
        "workspaces",
        "profiles",
        "plans",
        "subscriptions",
        "tenant_databases",
        "provisioning_jobs",
      ].some((name) => tenantTables.includes(name)) &&
      tenantSchemaFiles.rows.length === 1 &&
      tenantSchemaFiles.rows[0]?.name === "0001_business_schema.sql",
    { tenantTables, tenantSchemaFiles: tenantSchemaFiles.rows }
  )

  const copyVerification = await withService((client) =>
    verifyBusinessCopy({
      sourceClient: client,
      targetClient: tenantAdapter,
      workspaceId: W1,
    })
  )
  const tenantCounts = await Promise.all(
    BUSINESS_TABLES.map(async (table) => {
      const result = await tenant.query<{ c: number }>(
        `select count(*)::int as c from public."${table.name}" where workspace_id = $1`,
        [W1]
      )
      return [table.name, Number(result.rows[0]?.c ?? 0)] as const
    })
  )
  const tenantOtherCounts = await Promise.all(
    BUSINESS_TABLES.map(async (table) => {
      const result = await tenant.query<{ c: number }>(
        `select count(*)::int as c from public."${table.name}" where workspace_id = $1`,
        [W2]
      )
      return Number(result.rows[0]?.c ?? 0)
    })
  )
  const sharedStillHasW1 = await withService((client) =>
    queryOne<{ c: number }>(
      client,
      `select count(*)::int as c from public.orders where workspace_id = $1`,
      [W1]
    )
  )
  const sharedNoPurge = await withService((client) =>
    queryOne<{ c: number }>(
      client,
      `select count(*)::int as c from public.stores where workspace_id = $1`,
      [W1]
    )
  )
  check(
    "upgrade copies + verifies all business rows, isolates W2, and keeps the shared copy by default",
    copyVerification.ok &&
      copyVerification.tables.every((entry) => entry.ok) &&
      tenantCounts.every(([, count]) => count === 1) &&
      tenantOtherCounts.every((count) => count === 0) &&
      Number(sharedStillHasW1?.c ?? 0) === 1 &&
      Number(sharedNoPurge?.c ?? 0) === 1,
    {
      verification: copyVerification.tables.filter((entry) => !entry.ok),
      tenantCounts,
      tenantOtherCounts,
    }
  )

  // --- routing against the real shared registry ----------------------------
  const sharedPool = {
    id: "shared",
    end: async () => {},
  }
  const tenantPool = {
    id: "tenant-pglite",
    end: async () => {},
  }
  const factoryCalls: Array<{ uri: string; readOnly: boolean }> = []
  const router = createTenantRouter({
    getSharedPool: () => sharedPool as unknown as never,
    loadRegistry: (workspaceId) =>
      withService((client) =>
        queryOne(
          client,
          `select workspace_id, storage_mode::text as storage_mode, status,
                  connection_string_encrypted, neon_project_id, retained_until
           from public.tenant_databases where workspace_id = $1`,
          [workspaceId]
        )
      ),
    createDedicatedPool: (uri, options) => {
      factoryCalls.push({ uri, readOnly: options.readOnly })
      return tenantPool as unknown as never
    },
    decrypt: decryptTenantConnectionString,
  })
  const resolvedW1 = await router.resolve(W1)
  const resolvedW2 = await router.resolve(W2)
  const resolvedForged = await router.resolve("ffffffff-ffff-4fff-8fff-ffffffffffff")
  check(
    "resolveTenantPool routes W1 to its own tenant pool and W2/forged ids to shared",
    resolvedW1 === (tenantPool as unknown) &&
      resolvedW2 === (sharedPool as unknown) &&
      resolvedForged === (sharedPool as unknown) &&
      factoryCalls.length === 1 &&
      factoryCalls[0]?.uri === TENANT_URI &&
      factoryCalls[0]?.readOnly === false,
    { factoryCalls, resolvedW2, resolvedForged }
  )
  await router.closeAll()

  // --- RLS: registry + jobs are service-actor only -------------------------
  const userVisibility = await withClaims(
    { actor: "user", userId: U1, workspaceId: W1 },
    async (client) => {
      const registry = await client.query(
        `select count(*)::int as c from public.tenant_databases`
      )
      const jobs = await client.query(
        `select count(*)::int as c from public.provisioning_jobs`
      )
      const connection = await client.query(
        `select connection_string_encrypted from public.tenant_databases
         where workspace_id = $1`,
        [W1]
      )
      return {
        registry: Number((registry.rows[0] as { c: number }).c),
        jobs: Number((jobs.rows[0] as { c: number }).c),
        connectionRows: connection.rows.length,
      }
    }
  )
  const serviceVisibility = await withService(async (client) => {
    const registry = await client.query(
      `select count(*)::int as c from public.tenant_databases`
    )
    return Number((registry.rows[0] as { c: number }).c)
  })
  check(
    "tenant_databases and provisioning_jobs are unreadable to user actors (service-only RLS)",
    userVisibility.registry === 0 &&
      userVisibility.jobs === 0 &&
      userVisibility.connectionRows === 0 &&
      serviceVisibility === 2,
    { userVisibility, serviceVisibility }
  )

  // --- admin surface: read + retry only, no connection string --------------
  const failedJobId = "d0000000-0000-4000-8000-000000000001"
  await withService(async (client) => {
    await client.query(
      `insert into public.provisioning_jobs
         (id, workspace_id, kind, idempotency_key, status, current_step,
          attempts, error_code, error_detail)
       values ($1, $2, 'upgrade', 'failed-job-seed', 'failed', 'copy_rows', 2,
               'copy_rows_failed', 'boom')`,
      [failedJobId, W2]
    )
  })

  const adminList = await withClaims({ actor: "service", userId: U3 }, (client) =>
    listTenantsFromDb(client, {})
  )
  const w1Admin = adminList.tenants.find((row) => row.workspaceId === W1)
  const adminDetail = await withClaims(
    { actor: "service", userId: U3 },
    (client) => getTenantDetailFromDb(client, W1)
  )
  let nonAdminDenied = false
  try {
    await withClaims({ actor: "service", userId: U1 }, (client) =>
      listTenantsFromDb(client, {})
    )
  } catch (error) {
    nonAdminDenied = error instanceof DatabaseGuardError && error.code === "42501"
  }
  await withClaims({ actor: "user", userId: U3 }, (client) =>
    retryProvisioningJobFromDb(client, {
      jobId: failedJobId,
      reason: "resume after fix",
    })
  )
  const retriedJob = await withService((client) =>
    queryOne<{ status: string; attempts: number; error_code: string | null }>(
      client,
      `select status, attempts, error_code from public.provisioning_jobs where id = $1`,
      [failedJobId]
    )
  )
  const retryAudit = await withService((client) =>
    queryOne<{ c: number }>(
      client,
      `select count(*)::int as c from public.platform_audit_log
       where action = 'tenant.provisioning_retried' and target_id = $1`,
      [W2]
    )
  )
  check(
    "operator can list/detail tenants and retry a failed job; non-operators are denied",
    adminList.total === 2 &&
      w1Admin?.status === "active" &&
      w1Admin?.storageMode === "DEDICATED" &&
      w1Admin?.provisionedAt !== null &&
      adminDetail?.provisioningJobs.some((job) => job.status === "completed") === true &&
      nonAdminDenied &&
      retriedJob?.status === "pending" &&
      Number(retriedJob?.attempts) === 0 &&
      retriedJob?.error_code === null &&
      Number(retryAudit?.c ?? 0) === 1,
    { adminList, adminDetail, nonAdminDenied, retriedJob, retryAudit }
  )

  // --- downgrade: reverse copy + retention, no silent deletion ------------
  const standardVersion = await scalar<string>(
    `select pv.id::text
     from public.plan_versions pv join public.plans p on p.id = pv.plan_id
     where p.key = 'STANDARD' and pv.lifecycle = 'PUBLISHED'
     order by pv.version desc limit 1`
  )
  await withService(async (client) => {
    await client.query(
      `update public.subscriptions set plan_version_id = $1 where workspace_id = $2`,
      [standardVersion, W1]
    )
  })

  const downgrade = await downgradePremiumTenant({ workspaceId: W1 }, deps)
  const retainedRow = await withService((client) =>
    queryOne<{
      storage_mode: string
      status: string
      neon_project_id: string | null
      connection_string_encrypted: string | null
      retained_until: Date | null
    }>(
      client,
      `select storage_mode::text as storage_mode, status, neon_project_id,
              connection_string_encrypted, retained_until
       from public.tenant_databases where workspace_id = $1`,
      [W1]
    )
  )
  const reverseVerify = await withService((client) =>
    verifyBusinessCopy({
      sourceClient: tenantAdapter,
      targetClient: client,
      workspaceId: W1,
    })
  )
  const afterDowngradeTenantRows = await tenant.query<{ c: number }>(
    `select count(*)::int as c from public.orders where workspace_id = $1`,
    [W1]
  )
  const sharedRoutesAgain = await (async () => {
    const router2 = createTenantRouter({
      getSharedPool: () => sharedPool as unknown as never,
      loadRegistry: (workspaceId) =>
        withService((client) =>
          queryOne(
            client,
            `select workspace_id, storage_mode::text as storage_mode, status,
                    connection_string_encrypted, neon_project_id, retained_until
             from public.tenant_databases where workspace_id = $1`,
            [workspaceId]
          )
        ),
      createDedicatedPool: () => {
        throw new Error("should not create a tenant pool after downgrade")
      },
      decrypt: decryptTenantConnectionString,
    })
    const pool = await router2.resolve(W1)
    await router2.closeAll()
    return pool
  })()
  check(
    "downgrade reverse-copies + verifies, routes back to shared, and retains the premium DB",
    downgrade.ok &&
      downgrade.outcome === "downgraded" &&
      retainedRow?.storage_mode === "SHARED" &&
      retainedRow?.status === "retained" &&
      retainedRow?.neon_project_id === "proj-pglite-1" &&
      retainedRow?.connection_string_encrypted?.startsWith("v1:") === true &&
      retainedRow?.retained_until !== null &&
      reverseVerify.ok &&
      Number(afterDowngradeTenantRows.rows[0]?.c ?? 0) === 1 &&
      neonDeleted.length === 0 &&
      sharedRoutesAgain === (sharedPool as unknown),
    { downgrade, retainedRow, reverseVerify: reverseVerify.tables.filter((entry) => !entry.ok), neonDeleted }
  )

  const exportBeforeDelete = await exportTenantBusinessData({ workspaceId: W1 }, deps)
  check(
    "retained tenant can still be exported read-only without exposing credentials",
    exportBeforeDelete.ok &&
      openCalls.some((call) => call.readOnly === true) &&
      exportBeforeDelete.tables?.stores?.length === 1 &&
      exportBeforeDelete.tables?.orders?.length === 1 &&
      !JSON.stringify(exportBeforeDelete).includes("secret") &&
      !JSON.stringify(exportBeforeDelete).includes("ciphertext") &&
      exportBeforeDelete.tables?.store_courier_integrations?.length === 1,
    { ok: exportBeforeDelete.ok, code: exportBeforeDelete.code }
  )

  const earlyDelete = await deleteRetainedTenantDatabase(
    { workspaceId: W1, confirm: true, reason: "cleanup" },
    deps
  )
  currentTime = new Date(currentTime.getTime() + 31 * 86_400_000)
  const deleted = await deleteRetainedTenantDatabase(
    { workspaceId: W1, confirm: true, reason: "retention elapsed" },
    deps
  )
  const clearedRegistry = await withService((client) =>
    queryOne<{
      storage_mode: string
      status: string
      neon_project_id: string | null
      connection_string_encrypted: string | null
    }>(
      client,
      `select storage_mode::text as storage_mode, status, neon_project_id,
              connection_string_encrypted
       from public.tenant_databases where workspace_id = $1`,
      [W1]
    )
  )
  check(
    "deletion is refused before retention, then removes the Neon project only on explicit operator action",
    !earlyDelete.ok &&
      earlyDelete.code === "retention_not_elapsed" &&
      deleted.ok &&
      neonDeleted.length === 1 &&
      neonDeleted[0] === "proj-pglite-1" &&
      clearedRegistry?.storage_mode === "SHARED" &&
      clearedRegistry?.status === "active" &&
      clearedRegistry?.neon_project_id === null &&
      clearedRegistry?.connection_string_encrypted === null,
    { earlyDelete, deleted, neonDeleted, clearedRegistry }
  )

  // --- tenant migration runner is idempotent on re-run --------------------
  const tenantRerun = await runTenantMigrations(tenantAdapter)
  check(
    "tenant migration runner is idempotent on re-run",
    tenantRerun.applied.length === 0 && tenantRerun.schemaVersion === 1,
    tenantRerun
  )

  await shared.close()
  await tenant.close()

  if (failures > 0) {
    console.error(`\n${failures} premium apply check(s) failed.`)
    process.exit(1)
  }
  console.log(
    "\ncheck:premium:apply passed (PGlite x2 - mocked Neon API/WASM PostgreSQL, not Neon)."
  )
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
