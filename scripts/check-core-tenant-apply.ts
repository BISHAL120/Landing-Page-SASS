/**
 * Phase C3 core tenant paths against an in-memory PGlite.
 *
 * PGlite is WASM PostgreSQL 19, not Neon. This script proves the real SQL used
 * by the migrated repositories applies and behaves correctly under a non-owner
 * runtime role with GUC-keyed RLS:
 * - workspace creation, slug uniqueness, plan limit, allowance and registry rows
 * - store subdomain reserved/unique rules, store isolation, product save
 * - page draft/save/publish/rollback/unpublish scoping and conflict behaviour
 * - storefront resolve for platform subdomain and custom domain, public actor
 *   separation, and disappearance on unpublish/suspension
 * - tenancy membership vs non-member vs platform-admin separation
 * - invitation lookup, wrong-email denial, expiry, role promotion and decline
 * - workspace suspension reads/writes through control-plane RPCs
 *
 *   pnpm check:core:apply
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { PGlite } from "@electric-sql/pglite"

import {
  acceptInvitationForUser,
  declineInvitationForUser,
  type InvitationGateway,
} from "../lib/auth/action-core.ts"
import { hashInvitationToken } from "../lib/auth/invitation-token.ts"
import {
  acceptInvitationFromDb,
  declineInvitationFromDb,
  findInvitationByTokenHashFromDb,
} from "../lib/auth/invitation-neon.ts"
import { databaseError } from "../lib/db/errors.ts"
import type { QueryClient } from "../lib/db/query.ts"
import {
  getPageDraftDocumentFromDb,
  getPageEditorPageFromDb,
  listProfileNamesFromDb,
  listPublicationsForPageFromDb,
  publishPageFromDb,
  rollbackPageFromDb,
  savePageDraftFromDb,
  unpublishPageFromDb,
} from "../lib/pages/repository.ts"
import {
  createStoreFromDb,
  getStoreDetailFromDb,
  isStoreSubdomainAvailableFromDb,
  listStoresFromDb,
  saveProductFromDb,
} from "../lib/stores/repository.ts"
import {
  resolveStorefrontConsentFromDb,
  resolveStorefrontConversionFromDb,
  resolveStorefrontFromDb,
} from "../lib/storefront/repository.ts"
import {
  getMembershipFromDb,
  getWorkspaceBySlugFromDb,
  listWorkspacesForUserFromDb,
  resolveTenantModeFromDb,
} from "../lib/tenancy/repository.ts"
import {
  createWorkspaceFromDb,
  getPlanSummaryFromDb,
  getWorkspaceAccessStateFromDb,
  getWorkspaceAllowanceFromDb,
  insertInvitationFromDb,
  isWorkspaceSlugAvailableFromDb,
  listPendingInvitationsFromDb,
  listSuspendedWorkspacesFromDb,
  listWorkspaceMembersFromDb,
} from "../lib/workspaces/repository.ts"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const MIGRATIONS_DIR = join(ROOT, "db/migrations")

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
const U4 = "44444444-4444-4444-8444-444444444444"

type Claims = {
  actor: "user" | "service" | "public"
  userId?: string
  workspaceId?: string
}

async function main(): Promise<void> {
  const db = new PGlite()
  await db.waitReady

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8")
    try {
      await db.exec("begin")
      await db.exec(sql)
      await db.exec("commit")
      console.log(`ok    applied ${file}`)
    } catch (error) {
      await db.exec("rollback").catch(() => {})
      check(
        `apply ${file}`,
        false,
        error instanceof Error ? error.message : String(error)
      )
      await db.close()
      process.exit(1)
    }
  }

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

  const scalar = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await db.query<T>(sql, params)
    const row = result.rows[0] as Record<string, unknown>
    return row[Object.keys(row)[0]] as T
  }

  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await db.query<T>(sql, params)
    return result.rows[0]
  }

  const expectCode = async (
    run: () => Promise<unknown>,
    expected: string
  ): Promise<{ ok: boolean; error?: unknown }> => {
    try {
      await run()
      return { ok: false }
    } catch (error) {
      const info = databaseError(error)
      return { ok: info.code === expected, error: info }
    }
  }

  const userTx = <T>(
    userId: string,
    workspaceId: string | undefined,
    run: (client: QueryClient) => Promise<T>
  ) =>
    runtimeTransaction(
      { actor: "user", userId, workspaceId },
      run
    )

  // --- fixtures ------------------------------------------------------------
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `insert into public.auth_users (id, email, password_hash) values
         ($1, 'owner@example.bd', 'hash'),
         ($2, 'outsider@example.bd', 'hash'),
         ($3, 'admin@example.bd', 'hash'),
         ($4, 'invitee@example.bd', 'hash')`,
      [U1, U2, U3, U4]
    )
    await client.query(
      `insert into public.profiles (id, email, full_name) values
         ($1, 'owner@example.bd', 'Owner'),
         ($2, 'outsider@example.bd', 'Outsider'),
         ($3, 'admin@example.bd', 'Operator'),
         ($4, 'invitee@example.bd', 'Invitee')`,
      [U1, U2, U3, U4]
    )
    await client.query(
      `insert into public.platform_admins (user_id, email, note) values ($1, 'admin@example.bd', 'test operator')`,
      [U3]
    )
  })

  // --- workspaces / onboarding --------------------------------------------
  const alphaCreated = await userTx(U1, undefined, (client) =>
    createWorkspaceFromDb(client, {
      name: "Alpha Workspace",
      slug: "alpha",
      planKey: "FREE",
      interval: "MONTHLY",
    })
  )
  const W1 = await scalar<string>(
    "select id::text from public.workspaces where slug = 'alpha'"
  )
  check(
    "create_workspace provisions the workspace for its owner (FREE plan)",
    alphaCreated.ok && alphaCreated.slug === "alpha" && typeof W1 === "string",
    alphaCreated
  )

  const secondForOwner = await userTx(U1, undefined, (client) =>
    createWorkspaceFromDb(client, {
      name: "Alpha Two",
      slug: "alpha-two",
      planKey: "FREE",
      interval: "MONTHLY",
    })
  )
  const duplicateSlug = await userTx(U2, undefined, (client) =>
    createWorkspaceFromDb(client, {
      name: "Alpha",
      slug: "alpha",
      planKey: "FREE",
      interval: "MONTHLY",
    })
  )
  const betaCreated = await userTx(U2, undefined, (client) =>
    createWorkspaceFromDb(client, {
      name: "Beta Workspace",
      slug: "beta",
      planKey: "FREE",
      interval: "MONTHLY",
    })
  )
  const W2 = await scalar<string>(
    "select id::text from public.workspaces where slug = 'beta'"
  )
  check(
    "FREE allows one owned workspace; duplicate slugs return unique, not a second workspace",
    !secondForOwner.ok &&
      secondForOwner.kind === "plan_limit" &&
      secondForOwner.message.includes("1 workspace") &&
      !duplicateSlug.ok &&
      duplicateSlug.kind === "unique" &&
      betaCreated.ok &&
      betaCreated.slug === "beta",
    { secondForOwner, duplicateSlug, betaCreated }
  )

  const slugChecks = await userTx(U1, undefined, async (client) => ({
    taken: await isWorkspaceSlugAvailableFromDb(client, "alpha"),
    free: await isWorkspaceSlugAvailableFromDb(client, "fresh-slug"),
  }))
  const allowance = await userTx(U1, undefined, (client) =>
    getWorkspaceAllowanceFromDb(client)
  )
  const planSummary = await userTx(U1, W1, (client) =>
    getPlanSummaryFromDb(client, W1)
  )
  const registryRow = await one<{ storage_mode: string; provisioning_status: string }>(
    "select storage_mode, provisioning_status from public.tenant_databases where workspace_id = $1",
    [W1]
  )
  check(
    "slug availability, allowance, plan summary and tenant registry agree on creation",
    slugChecks.taken === false &&
      slugChecks.free === true &&
      allowance.maxWorkspaces === 1 &&
      allowance.used === 1 &&
      allowance.canCreate === false &&
      planSummary?.planKey === "FREE" &&
      planSummary.status === "ACTIVE" &&
      typeof planSummary.currentPeriodEnd === "string" &&
      registryRow.storage_mode === "SHARED" &&
      registryRow.provisioning_status === "READY",
    { slugChecks, allowance, planSummary, registryRow }
  )

  // --- stores --------------------------------------------------------------
  const S1result = await userTx(U1, W1, (client) =>
    createStoreFromDb(client, {
      workspaceId: W1,
      name: "Alpha Shop",
      subdomain: "alpha-shop",
      currency: "BDT",
    })
  )
  const S1 = S1result.ok ? S1result.storeId : ""
  check(
    "create_store creates the store in BDT with Asia/Dhaka defaults",
    S1result.ok &&
      S1result.subdomain === "alpha-shop" &&
      (await scalar<string>(
        "select currency || '|' || timezone from public.stores where id = $1",
        [S1]
      )) === "BDT|Asia/Dhaka",
    S1result
  )

  const reserved = await userTx(U1, W1, (client) =>
    createStoreFromDb(client, {
      workspaceId: W1,
      name: "Admin",
      subdomain: "admin",
      currency: "BDT",
    })
  )
  const reservedCode = await expectCode(
    () =>
      userTx(U1, W1, (client) =>
        client.query(
          "SELECT * FROM create_store($1, $2, $3, $4)",
          [W1, "Admin", "admin", "BDT"]
        )
      ),
    "22023"
  )
  check(
    "reserved subdomains are refused by the database (22023)",
    !reserved.ok &&
      reserved.message.toLowerCase().includes("reserved") &&
      reservedCode.ok,
    { reserved, reservedCode }
  )

  const collision = await userTx(U2, W2, (client) =>
    createStoreFromDb(client, {
      workspaceId: W2,
      name: "Impostor",
      subdomain: "alpha-shop",
      currency: "BDT",
    })
  )
  const S2result = await userTx(U2, W2, (client) =>
    createStoreFromDb(client, {
      workspaceId: W2,
      name: "Beta Shop",
      subdomain: "beta-shop",
      currency: "BDT",
    })
  )
  const subdomainChecks = await userTx(U2, W2, async (client) => ({
    taken: await isStoreSubdomainAvailableFromDb(client, "alpha-shop"),
    free: await isStoreSubdomainAvailableFromDb(client, "gamma-shop"),
  }))
  check(
    "store subdomains are globally unique; collisions do not burn the other workspace's slot",
    !collision.ok &&
      collision.kind === "unique" &&
      S2result.ok &&
      subdomainChecks.taken === false &&
      subdomainChecks.free === true &&
      (await scalar<number>(
        "select count(*)::int from public.stores where workspace_id = $1",
        [W2]
      )) === 1,
    { collision, S2result, subdomainChecks }
  )

  const storeDetailInitial = await userTx(U1, W1, (client) =>
    getStoreDetailFromDb(client, W1, S1)
  )
  const storeDetailCross = await userTx(U2, W2, (client) =>
    getStoreDetailFromDb(client, W1, S1)
  )
  check(
    "create_store provisions settings, canonical domain and a store scoped to its workspace",
    storeDetailInitial !== null &&
      storeDetailInitial.store.status === "DRAFT" &&
      storeDetailInitial.settings?.store_id === S1 &&
      storeDetailInitial.domains.some(
        (domain) =>
          domain.hostname === "alpha-shop.bikry.store" &&
          domain.is_canonical === true &&
          domain.status === "ACTIVE"
      ) &&
      storeDetailCross === null,
    { storeDetailInitial, storeDetailCross }
  )

  const productSaved = await userTx(U1, W1, (client) =>
    saveProductFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      productData: {
        title: "Shirt",
        summary: "Cotton",
        description: "Soft cotton shirt",
        sku: null,
        price_minor: 9500,
        compare_at_price_minor: null,
        cost_per_item_minor: null,
        availability: "AVAILABLE",
        track_inventory: false,
        stock_quantity: 0,
        low_stock_threshold: null,
        allow_backorder: false,
        requires_shipping: true,
        weight_grams: null,
        taxable: true,
        meta_title: null,
        meta_description: null,
      },
      variantsData: [
        {
          name: "M",
          sku: null,
          price_minor: 10500,
          compare_at_price_minor: null,
          stock_quantity: 5,
          is_active: true,
        },
      ],
      addonsData: [],
      imagesData: [],
    })
  )
  const productCross = await userTx(U2, W2, (client) =>
    saveProductFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      productData: { title: "Hijack" },
      variantsData: [],
      addonsData: [],
      imagesData: [],
    })
  )
  const storeDetailProduct = await userTx(U1, W1, (client) =>
    getStoreDetailFromDb(client, W1, S1)
  )
  check(
    "save_product writes the store product/variant for its workspace and denies another",
    productSaved.ok &&
      !productCross.ok &&
      productCross.code === "42501" &&
      storeDetailProduct?.product?.title === "Shirt" &&
      storeDetailProduct.product.currency === "BDT" &&
      storeDetailProduct.variants.length === 1 &&
      storeDetailProduct.variants[0]?.price_minor === 10500,
    { productSaved, productCross }
  )

  const storeList = await userTx(U1, W1, (client) =>
    listStoresFromDb(client, W1)
  )
  const outsiderStoreList = await userTx(U2, W2, (client) =>
    listStoresFromDb(client, W1)
  )
  check(
    "store list joins the product and canonical hostname and is tenant-scoped",
    storeList.length === 1 &&
      storeList[0]?.id === S1 &&
      storeList[0]?.hostname === "alpha-shop.bikry.store" &&
      storeList[0]?.productTitle === "Shirt" &&
      storeList[0]?.priceMinor === 9500 &&
      storeList[0]?.productAvailability === "AVAILABLE" &&
      outsiderStoreList.length === 0,
    { storeList, outsiderStoreList }
  )

  // --- pages ---------------------------------------------------------------
  const initialPage = await userTx(U1, W1, (client) =>
    getPageEditorPageFromDb(client, W1, S1)
  )
  const pageId = initialPage?.id ?? ""
  check(
    "a new store has a main page and an empty draft at revision 0",
    initialPage !== null &&
      initialPage.draft?.revision === 0 &&
      Array.isArray(
        (initialPage.draft.document as { sections?: unknown[] }).sections
      ),
    initialPage
  )

  const doc1 = {
    schemaVersion: 1,
    sections: [
      {
        instanceId: "hero-1",
        component: "hero",
        variant: "split",
        version: 1,
        props: { heading: "Hello" },
      },
    ],
  }

  const saved1 = await userTx(U1, W1, (client) =>
    savePageDraftFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      document: doc1,
      expectedRevision: 0,
      schemaVersion: 1,
    })
  )
  const savedCross = await userTx(U2, W2, (client) =>
    savePageDraftFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      document: doc1,
      expectedRevision: 0,
      schemaVersion: 1,
    })
  )
  const savedConflict = await userTx(U1, W1, (client) =>
    savePageDraftFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      document: doc1,
      expectedRevision: 99,
      schemaVersion: 1,
    })
  )
  check(
    "save_page_draft bumps the revision, rejects stale revisions and denies cross-tenant writes",
    saved1.ok &&
      saved1.revision === 1 &&
      !savedCross.ok &&
      savedCross.code === "42501" &&
      !savedConflict.ok &&
      savedConflict.code === "P0011" &&
      savedConflict.message.includes("current 1"),
    { saved1, savedCross, savedConflict }
  )

  const published1 = await userTx(U1, W1, (client) =>
    publishPageFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      expectedRevision: 1,
    })
  )
  const publishCross = await userTx(U2, W2, (client) =>
    publishPageFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      expectedRevision: 1,
    })
  )
  check(
    "publish_page creates the first publication and denies another workspace",
    published1.ok &&
      published1.publication.sequence === 1 &&
      !publishCross.ok &&
      publishCross.code === "42501",
    { published1, publishCross }
  )

  // --- storefront resolution ----------------------------------------------
  const resolvedSubdomain = await runtimeTransaction({ actor: "public" }, (client) =>
    resolveStorefrontFromDb(client, "alpha-shop.bikry.store")
  )
  const resolvedUnknown = await runtimeTransaction({ actor: "public" }, (client) =>
    resolveStorefrontFromDb(client, "missing.bikry.store")
  )
  const publicTableRows = await runtimeTransaction({ actor: "public" }, (client) =>
    client.query("select count(*)::int as c from public.stores")
  )
  const conversionBefore = await runtimeTransaction(
    { actor: "service" },
    (client) => resolveStorefrontConversionFromDb(client, "alpha-shop.bikry.store")
  )
  let publicConversion: "error" | "null" | "row" = "null"
  try {
    const row = await runtimeTransaction({ actor: "public" }, (client) =>
      resolveStorefrontConversionFromDb(client, "alpha-shop.bikry.store")
    )
    publicConversion = row ? "row" : "null"
  } catch (error) {
    publicConversion = databaseError(error).code === "42501" ? "error" : "null"
  }
  const consentMode = await runtimeTransaction({ actor: "public" }, (client) =>
    resolveStorefrontConsentFromDb(client, "alpha-shop.bikry.store")
  )
  check(
    "resolve_storefront serves the published subdomain for the public actor while direct tables are closed",
    resolvedSubdomain?.store_id === S1 &&
      resolvedSubdomain.workspace_id === W1 &&
      resolvedSubdomain.publication_id ===
        (published1.ok ? published1.publication.id : null),
    { resolvedSubdomain, published1 }
  )
  check(
    "public resolution maps document, BDT store settings, product, variants and consent defaults",
    resolvedSubdomain?.store_currency === "BDT" &&
      resolvedSubdomain.store_name === "Alpha Shop" &&
      resolvedSubdomain.canonical_hostname === "alpha-shop.bikry.store" &&
      (resolvedSubdomain.document as { sections: Array<{ instanceId: string }> })
        .sections[0]?.instanceId === "hero-1" &&
      (resolvedSubdomain.product as { title: string; priceMinor: number })
        .title === "Shirt" &&
      (resolvedSubdomain.product as { priceMinor: number }).priceMinor === 9500 &&
      Array.isArray(resolvedSubdomain.variants) &&
      (resolvedSubdomain.variants as unknown[]).length === 1 &&
      resolvedUnknown === null &&
      Number((publicTableRows.rows[0] as { c: number }).c) === 0 &&
      conversionBefore === null &&
      publicConversion !== "row" &&
      consentMode === "OPTIONAL",
    {
      resolvedSubdomain,
      resolvedUnknown,
      publicTableRows: publicTableRows.rows,
      conversionBefore,
      publicConversion,
      consentMode,
    }
  )

  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `insert into public.domains (
         workspace_id, store_id, hostname, type, status, is_canonical, verified_at
       ) values ($1, $2, 'shop.alpha.bd', 'CUSTOM', 'ACTIVE', false, now())`,
      [W1, S1]
    )
  })
  const resolvedCustom = await runtimeTransaction({ actor: "public" }, (client) =>
    resolveStorefrontFromDb(client, "shop.alpha.bd")
  )
  await runtimeTransaction({ actor: "service" }, async (client) => {
    await client.query(
      `update public.domains set is_canonical = false where store_id = $1 and is_canonical`,
      [S1]
    )
    await client.query(
      `update public.domains set is_canonical = true where store_id = $1 and hostname = 'shop.alpha.bd'`,
      [S1]
    )
  })
  const resolvedCustomCanonical = await runtimeTransaction(
    { actor: "public" },
    (client) => resolveStorefrontFromDb(client, "shop.alpha.bd")
  )
  const resolvedSubdomainCanonical = await runtimeTransaction(
    { actor: "public" },
    (client) => resolveStorefrontFromDb(client, "alpha-shop.bikry.store")
  )
  check(
    "custom domain resolves to the same store and becomes the canonical hostname when marked canonical",
    resolvedCustom?.store_id === S1 &&
      resolvedCustom.canonical_hostname === "alpha-shop.bikry.store" &&
      resolvedCustomCanonical?.store_id === S1 &&
      resolvedCustomCanonical.canonical_hostname === "shop.alpha.bd" &&
      resolvedSubdomainCanonical?.store_id === S1 &&
      resolvedSubdomainCanonical.canonical_hostname === "shop.alpha.bd",
    { resolvedCustom, resolvedCustomCanonical, resolvedSubdomainCanonical }
  )

  const doc2 = {
    schemaVersion: 1,
    sections: [
      {
        instanceId: "hero-1",
        component: "hero",
        variant: "split",
        version: 1,
        props: { heading: "Updated" },
      },
    ],
  }
  const saved2 = await userTx(U1, W1, (client) =>
    savePageDraftFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      document: doc2,
      expectedRevision: 1,
      schemaVersion: 1,
    })
  )
  const published2 = await userTx(U1, W1, (client) =>
    publishPageFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      expectedRevision: 2,
    })
  )
  const resolvedUpdated = await runtimeTransaction({ actor: "public" }, (client) =>
    resolveStorefrontFromDb(client, "alpha-shop.bikry.store")
  )
  const revision1Id = await scalar<string>(
    `select id::text from public.page_revisions
     where store_id = $1 and source_draft_revision = 1
     order by created_at asc limit 1`,
    [S1]
  )
  const rolledBack = await userTx(U1, W1, (client) =>
    rollbackPageFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      revisionId: revision1Id,
    })
  )
  const rollbackCross = await userTx(U2, W2, (client) =>
    rollbackPageFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      revisionId: revision1Id,
    })
  )
  const resolvedRolledBack = await runtimeTransaction(
    { actor: "public" },
    (client) => resolveStorefrontFromDb(client, "alpha-shop.bikry.store")
  )
  const publications = await userTx(U1, W1, (client) =>
    listPublicationsForPageFromDb(client, pageId)
  )
  const profileNames = await userTx(U1, W1, (client) =>
    listProfileNamesFromDb(client, [U1])
  )
  check(
    "second publish updates the storefront, rollback republishes revision 1, and cross-tenant rollback is denied",
    saved2.ok &&
      published2.ok &&
      published2.publication.sequence === 2 &&
      (
        (resolvedUpdated?.document as { sections: Array<{ props: { heading: string } }> })
          .sections[0]?.props.heading === "Updated"
      ) &&
      rolledBack.ok &&
      !rollbackCross.ok &&
      rollbackCross.code === "42501" &&
      (
        (resolvedRolledBack?.document as { sections: Array<{ props: { heading: string } }> })
          .sections[0]?.props.heading === "Hello"
      ) &&
      publications[0]?.kind === "ROLLBACK" &&
      publications[0]?.sequence === 3 &&
      profileNames.get(U1) === "Owner",
    { saved2, published2, rolledBack, rollbackCross, publications }
  )

  const unpublishCross = await userTx(U2, W2, (client) =>
    unpublishPageFromDb(client, { workspaceId: W1, storeId: S1 })
  )
  const unpublished = await userTx(U1, W1, (client) =>
    unpublishPageFromDb(client, { workspaceId: W1, storeId: S1 })
  )
  const resolvedUnpublished = await runtimeTransaction(
    { actor: "public" },
    (client) => resolveStorefrontFromDb(client, "alpha-shop.bikry.store")
  )
  const storeStatusAfterUnpublish = await scalar<string>(
    "select status::text from public.stores where id = $1",
    [S1]
  )
  check(
    "unpublish_page hides a published storefront (404) and denies another workspace",
    !unpublishCross.ok &&
      unpublishCross.code === "42501" &&
      unpublished.ok &&
      resolvedUnpublished === null &&
      storeStatusAfterUnpublish === "UNPUBLISHED",
    { unpublishCross, unpublished, resolvedUnpublished, storeStatusAfterUnpublish }
  )

  const republished = await userTx(U1, W1, (client) =>
    publishPageFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      expectedRevision: 2,
    })
  )
  const resolvedRepublished = await runtimeTransaction(
    { actor: "public" },
    (client) => resolveStorefrontFromDb(client, "shop.alpha.bd")
  )
  const draftCross = await userTx(U2, W2, (client) =>
    client.query(
      "select count(*)::int as c from public.page_drafts where workspace_id = $1",
      [W1]
    )
  )
  check(
    "republishing restores resolution on the canonical custom domain and drafts stay tenant-isolated",
    republished.ok &&
      republished.publication.sequence === 4 &&
      resolvedRepublished?.store_id === S1 &&
      resolvedRepublished.canonical_hostname === "shop.alpha.bd" &&
      Number((draftCross.rows[0] as { c: number }).c) === 0,
    { republished, resolvedRepublished, draftCross: draftCross.rows }
  )

  // --- tenancy router authorization ---------------------------------------
  const membership = await userTx(U1, W1, (client) =>
    getMembershipFromDb(client, W1, U1)
  )
  const nonMember = await userTx(U2, W2, (client) =>
    getMembershipFromDb(client, W1, U2)
  )
  const platformAdminIsAdmin = await userTx(U3, undefined, (client) =>
    client.query("select public.is_platform_admin() as admin")
  )
  const platformAdminMembership = await userTx(U3, undefined, (client) =>
    getMembershipFromDb(client, W1, U3)
  )
  const platformAdminWorkspace = await userTx(U3, undefined, (client) =>
    getWorkspaceBySlugFromDb(client, "alpha")
  )
  const platformAdminWorkspaces = await userTx(U3, undefined, (client) =>
    listWorkspacesForUserFromDb(client, U3)
  )
  const user1Workspaces = await userTx(U1, undefined, (client) =>
    listWorkspacesForUserFromDb(client, U1)
  )
  const user2Workspaces = await userTx(U2, undefined, (client) =>
    listWorkspacesForUserFromDb(client, U2)
  )
  const user1Slug = await userTx(U1, undefined, (client) =>
    getWorkspaceBySlugFromDb(client, "alpha")
  )
  const user2Slug = await userTx(U2, undefined, (client) =>
    getWorkspaceBySlugFromDb(client, "alpha")
  )
  const tenantModeUser = await userTx(U1, W1, (client) =>
    resolveTenantModeFromDb(client, W1)
  )
  const tenantModeService = await runtimeTransaction({ actor: "service" }, (client) =>
    resolveTenantModeFromDb(client, W1)
  )
  check(
    "membership is per-workspace: owner sees own workspace, non-member is denied, platform admin does not become a member",
    membership?.role === "OWNER" &&
      membership.status === "ACTIVE" &&
      nonMember === null &&
      (platformAdminIsAdmin.rows[0] as { admin: boolean }).admin === true &&
      platformAdminMembership === null &&
      platformAdminWorkspace === null &&
      platformAdminWorkspaces.length === 0 &&
      user1Workspaces.length === 1 &&
      user1Workspaces[0]?.slug === "alpha" &&
      user2Workspaces.length === 1 &&
      user2Workspaces[0]?.slug === "beta" &&
      user1Slug?.id === W1 &&
      user2Slug === null &&
      tenantModeUser === "SHARED" &&
      tenantModeService === "SHARED",
    {
      membership,
      nonMember,
      platformAdminIsAdmin: platformAdminIsAdmin.rows,
      platformAdminMembership,
      platformAdminWorkspace,
      platformAdminWorkspaces,
      user1Workspaces,
      user2Workspaces,
      user1Slug,
      user2Slug,
    }
  )

  const directCounts = await userTx(U1, W1, async (client) => {
    const workspaces = await client.query(
      "select count(*)::int as c from public.workspaces"
    )
    const stores = await client.query(
      "select count(*)::int as c from public.stores"
    )
    const pages = await client.query(
      "select count(*)::int as c from public.pages"
    )
    const drafts = await client.query(
      "select count(*)::int as c from public.page_drafts"
    )
    return {
      workspaces: Number((workspaces.rows[0] as { c: number }).c),
      stores: Number((stores.rows[0] as { c: number }).c),
      pages: Number((pages.rows[0] as { c: number }).c),
      drafts: Number((drafts.rows[0] as { c: number }).c),
    }
  })
  const outsiderCounts = await userTx(U2, W2, async (client) => {
    const stores = await client.query(
      "select count(*)::int as c from public.stores"
    )
    const draftFiles = await client.query(
      "select count(*)::int as c from public.page_drafts"
    )
    return {
      stores: Number((stores.rows[0] as { c: number }).c),
      drafts: Number((draftFiles.rows[0] as { c: number }).c),
    }
  })
  check(
    "RLS confines direct reads of workspaces/stores/pages/drafts to the caller's tenant",
    directCounts.workspaces === 1 &&
      directCounts.stores === 1 &&
      directCounts.pages === 1 &&
      directCounts.drafts === 1 &&
      outsiderCounts.stores === 1 &&
      outsiderCounts.drafts === 1,
    { directCounts, outsiderCounts }
  )

  // --- invitations ---------------------------------------------------------
  const now = new Date()
  const token1 = "invite-token-1"
  const invite1 = await userTx(U1, W1, (client) =>
    insertInvitationFromDb(client, {
      workspaceId: W1,
      email: "invitee@example.bd",
      role: "STAFF",
      tokenHash: hashInvitationToken(token1),
      invitedBy: U1,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    })
  )
  const inviteCross = await userTx(U2, W2, (client) =>
    insertInvitationFromDb(client, {
      workspaceId: W1,
      email: "cross@example.bd",
      role: "STAFF",
      tokenHash: hashInvitationToken("cross-token"),
      invitedBy: U2,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    })
  )
  check(
    "workspace invitations can be created by an admin and are denied cross-tenant",
    invite1.ok &&
      inviteCross.ok === false &&
      inviteCross.code === "42501",
    { invite1, inviteCross }
  )

  const serviceGateway = (): InvitationGateway => ({
    findInvitationByTokenHash: (hash) =>
      runtimeTransaction({ actor: "service" }, (client) =>
        findInvitationByTokenHashFromDb(client, hash)
      ),
    acceptInvitation: (input) =>
      runtimeTransaction({ actor: "service" }, (client) =>
        acceptInvitationFromDb(client, input)
      ),
    declineInvitation: (input) =>
      runtimeTransaction({ actor: "service" }, (client) =>
        declineInvitationFromDb(client, input)
      ),
  })

  const lookup = await runtimeTransaction({ actor: "service" }, (client) =>
    findInvitationByTokenHashFromDb(client, hashInvitationToken(token1))
  )
  const wrongEmailAccept = await acceptInvitationForUser({
    gateway: serviceGateway(),
    user: { id: U4, email: "other@example.bd" },
    token: token1,
    now,
  })
  const membershipBeforeAccept = await scalar<number>(
    "select count(*)::int from public.workspace_memberships where workspace_id = $1 and user_id = $2",
    [W1, U4]
  )
  check(
    "invitation lookup joins workspace/inviter and wrong-email acceptance is denied with no membership written",
    lookup?.workspaceName === "Alpha Workspace" &&
      lookup.workspaceSlug === "alpha" &&
      lookup.inviterName === "Owner" &&
      lookup.email === "invitee@example.bd" &&
      lookup.expiresAt instanceof Date &&
      !wrongEmailAccept.ok &&
      wrongEmailAccept.error.includes("email address") &&
      membershipBeforeAccept === 0,
    { lookup, wrongEmailAccept }
  )

  const pendingBeforeAccept = await userTx(U1, W1, (client) =>
    listPendingInvitationsFromDb(client, W1, now)
  )
  const pendingCross = await userTx(U2, W2, (client) =>
    listPendingInvitationsFromDb(client, W1, now)
  )
  check(
    "pending invitations list is scoped to the admin's workspace and excludes expired links",
    pendingBeforeAccept.length === 1 &&
      pendingBeforeAccept[0]?.email === "invitee@example.bd" &&
      pendingBeforeAccept[0]?.role === "STAFF" &&
      typeof pendingBeforeAccept[0]?.expiresAt === "string" &&
      pendingCross.length === 0,
    { pendingBeforeAccept, pendingCross }
  )

  const accepted = await acceptInvitationForUser({
    gateway: serviceGateway(),
    user: { id: U4, email: "invitee@example.bd" },
    token: token1,
    now,
  })
  const reaccepted = await acceptInvitationForUser({
    gateway: serviceGateway(),
    user: { id: U4, email: "invitee@example.bd" },
    token: token1,
    now,
  })
  const membershipAfterAccept = await one<{ role: string; status: string }>(
    "select role::text as role, status::text as status from public.workspace_memberships where workspace_id = $1 and user_id = $2",
    [W1, U4]
  )
  check(
    "a matching live invitation is accepted once and writes an ACTIVE membership",
    accepted.ok &&
      accepted.data.workspaceId === W1 &&
      !reaccepted.ok &&
      reaccepted.error.includes("invalid or has expired") &&
      membershipAfterAccept.role === "STAFF" &&
      membershipAfterAccept.status === "ACTIVE",
    { accepted, reaccepted, membershipAfterAccept }
  )

  const token2 = "invite-token-2"
  const invite2 = await userTx(U1, W1, (client) =>
    insertInvitationFromDb(client, {
      workspaceId: W1,
      email: "invitee@example.bd",
      role: "ADMIN",
      tokenHash: hashInvitationToken(token2),
      invitedBy: U1,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    })
  )
  const promoted = await acceptInvitationForUser({
    gateway: serviceGateway(),
    user: { id: U4, email: "invitee@example.bd" },
    token: token2,
    now,
  })
  const token3 = "invite-token-3"
  const invite3 = await userTx(U1, W1, (client) =>
    insertInvitationFromDb(client, {
      workspaceId: W1,
      email: "invitee@example.bd",
      role: "STAFF",
      tokenHash: hashInvitationToken(token3),
      invitedBy: U1,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    })
  )
  const demotedAttempt = await acceptInvitationForUser({
    gateway: serviceGateway(),
    user: { id: U4, email: "invitee@example.bd" },
    token: token3,
    now,
  })
  const roleAfterPromotion = await scalar<string>(
    "select role::text from public.workspace_memberships where workspace_id = $1 and user_id = $2",
    [W1, U4]
  )
  check(
    "accepting an ADMIN invitation promotes the membership and a later STAFF invitation never lowers it",
    invite2.ok &&
      promoted.ok &&
      invite3.ok &&
      demotedAttempt.ok &&
      roleAfterPromotion === "ADMIN",
    { invite2, promoted, invite3, demotedAttempt, roleAfterPromotion }
  )

  const expiredToken = "invite-token-expired"
  const expiredInvite = await userTx(U1, W1, (client) =>
    insertInvitationFromDb(client, {
      workspaceId: W1,
      email: "invitee@example.bd",
      role: "ADMIN",
      tokenHash: hashInvitationToken(expiredToken),
      invitedBy: U1,
      expiresAt: new Date(now.getTime() - 60 * 60 * 1000),
    })
  )
  const expiredAccept = await acceptInvitationForUser({
    gateway: serviceGateway(),
    user: { id: U4, email: "invitee@example.bd" },
    token: expiredToken,
    now,
  })
  const expiredRow = await userTx(U1, W1, (client) =>
    getPageDraftDocumentFromDb(client, W1, S1)
  )
  const expiredAcceptedAt = await scalar<Date | null>(
    "select accepted_at from public.workspace_invitations where token_hash = $1",
    [hashInvitationToken(expiredToken)]
  )
  check(
    "an expired invitation is refused and remains unaccepted",
    expiredInvite.ok &&
      !expiredAccept.ok &&
      expiredAccept.error.includes("invalid or has expired") &&
      expiredAcceptedAt === null &&
      expiredRow !== null,
    { expiredInvite, expiredAccept, expiredAcceptedAt }
  )

  const declineToken = "invite-token-decline"
  const declineInvite = await userTx(U1, W1, (client) =>
    insertInvitationFromDb(client, {
      workspaceId: W1,
      email: "invitee@example.bd",
      role: "STAFF",
      tokenHash: hashInvitationToken(declineToken),
      invitedBy: U1,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    })
  )
  const declineWrongEmail = await declineInvitationForUser({
    gateway: serviceGateway(),
    user: { id: U4, email: "other@example.bd" },
    token: declineToken,
    now,
  })
  const declined = await declineInvitationForUser({
    gateway: serviceGateway(),
    user: { id: U4, email: "invitee@example.bd" },
    token: declineToken,
    now,
  })
  const acceptAfterDecline = await acceptInvitationForUser({
    gateway: serviceGateway(),
    user: { id: U4, email: "invitee@example.bd" },
    token: declineToken,
    now,
  })
  check(
    "declining requires the matching email, revokes the invitation, and a later accept is refused",
    declineInvite.ok &&
      !declineWrongEmail.ok &&
      declined.ok &&
      !acceptAfterDecline.ok &&
      acceptAfterDecline.error.includes("invalid or has expired"),
    { declineWrongEmail, declined, acceptAfterDecline }
  )

  // --- workspace suspension ------------------------------------------------
  const memberList = await userTx(U1, W1, (client) =>
    listWorkspaceMembersFromDb(client, W1)
  )
  check(
    "member listing includes the owner and the accepted invitee",
    memberList.length === 2 &&
      memberList.some((member) => member.userId === U1 && member.role === "OWNER") &&
      memberList.some((member) => member.userId === U4 && member.role === "ADMIN"),
    memberList
  )

  const ownerSuspend = await expectCode(
    () =>
      userTx(U1, W1, (client) =>
        client.query("select public.admin_suspend_workspace($1, $2)", [
          W1,
          "not allowed",
        ])
      ),
    "42501"
  )
  await runtimeTransaction({ actor: "user", userId: U3 }, (client) =>
    client.query("select public.admin_suspend_workspace($1, $2)", [
      W1,
      "Payment abuse",
    ])
  )
  const accessState = await userTx(U1, undefined, (client) =>
    getWorkspaceAccessStateFromDb(client, "alpha")
  )
  const suspendedList = await userTx(U1, undefined, (client) =>
    listSuspendedWorkspacesFromDb(client)
  )
  const hiddenWorkspace = await userTx(U1, undefined, (client) =>
    getWorkspaceBySlugFromDb(client, "alpha")
  )
  const hiddenList = await userTx(U1, undefined, (client) =>
    listWorkspacesForUserFromDb(client, U1)
  )
  const nonMemberState = await userTx(U2, W2, (client) =>
    getWorkspaceAccessStateFromDb(client, "alpha")
  )
  const suspendedResolve = await runtimeTransaction(
    { actor: "public" },
    (client) => resolveStorefrontFromDb(client, "shop.alpha.bd")
  )
  check(
    "suspending a workspace hides it from members and storefronts but explains itself through the access door",
    ownerSuspend.ok &&
      accessState?.status === "SUSPENDED" &&
      accessState.suspendedReason === "Payment abuse" &&
      suspendedList.length === 1 &&
      suspendedList[0]?.slug === "alpha" &&
      hiddenWorkspace === null &&
      hiddenList.length === 0 &&
      nonMemberState === null &&
      suspendedResolve === null,
    {
      ownerSuspend,
      accessState,
      suspendedList,
      hiddenWorkspace,
      hiddenList,
      nonMemberState,
      suspendedResolve,
    }
  )

  await runtimeTransaction({ actor: "user", userId: U3 }, (client) =>
    client.query("select public.admin_reactivate_workspace($1, $2)", [
      W1,
      "resolved",
    ])
  )
  const reactivatedState = await userTx(U1, undefined, (client) =>
    getWorkspaceAccessStateFromDb(client, "alpha")
  )
  const reactivatedList = await userTx(U1, undefined, (client) =>
    listWorkspacesForUserFromDb(client, U1)
  )
  const reactivatedResolve = await runtimeTransaction(
    { actor: "public" },
    (client) => resolveStorefrontFromDb(client, "shop.alpha.bd")
  )
  check(
    "reactivating restores workspace visibility and storefront resolution",
    reactivatedState?.status === "ACTIVE" &&
      reactivatedList.length === 1 &&
      reactivatedList[0]?.slug === "alpha" &&
      reactivatedResolve?.store_id === S1,
    { reactivatedState, reactivatedList, reactivatedResolve }
  )

  // --- profile suspension via control-plane profile status -----------------
  await runtimeTransaction({ actor: "user", userId: U3 }, (client) =>
    client.query("select public.admin_suspend_profile($1, $2)", [
      U4,
      "Abuse",
    ])
  )
  const suspendedMember = await userTx(U4, W1, (client) =>
    getMembershipFromDb(client, W1, U4)
  )
  const suspendedDraft = await userTx(U4, W1, (client) =>
    savePageDraftFromDb(client, {
      workspaceId: W1,
      storeId: S1,
      document: doc2,
      expectedRevision: 2,
      schemaVersion: 1,
    })
  )
  await runtimeTransaction({ actor: "user", userId: U3 }, (client) =>
    client.query("select public.admin_reactivate_profile($1, $2)", [
      U4,
      "resolved",
    ])
  )
  const reactivatedMember = await userTx(U4, W1, (client) =>
    getMembershipFromDb(client, W1, U4)
  )
  check(
    "a suspended profile loses workspace membership access until an operator reactivates it",
    suspendedMember === null &&
      !suspendedDraft.ok &&
      suspendedDraft.code === "42501" &&
      reactivatedMember?.role === "ADMIN",
    { suspendedMember, suspendedDraft, reactivatedMember }
  )

  await db.close()

  if (failures > 0) {
    console.error(`\n${failures} core-tenant apply check(s) failed.`)
    process.exit(1)
  }
  console.log(
    "\ncheck:core:apply passed (PGlite - WASM PostgreSQL, not Neon)."
  )
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exit(1)
})
