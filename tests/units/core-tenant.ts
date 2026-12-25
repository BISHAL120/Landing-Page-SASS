/**
 * Phase C3 core tenant paths: workspaces, stores, pages, storefront resolution,
 * the tenancy router and the invitation bridge.
 *
 * Mocked - no Postgres, no Next request context, no network. Every SQL-touching
 * assertion runs through a fake query client that records the SQL text and bind
 * parameters, so the logic layer is exercised without a database:
 * - workspace creation/onboarding error mapping and slug availability
 * - store subdomain validation (reserved names), uniqueness/limit mapping
 * - page draft/publish/rollback/unpublish scoping and conflict mapping
 * - storefront resolution by subdomain and custom domain (host translation)
 * - tenancy membership vs non-member vs platform-admin separation
 * - invitation lookup, email-match denial, expiry and role preservation
 *
 * Real SQL execution (RLS, state transitions, storefront resolver, tenancy
 * functions) is covered separately by `pnpm check:core:apply` on PGlite.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import type { QueryClient } from "../../lib/db/query.ts"
import {
  acceptInvitationForUser,
  declineInvitationForUser,
  highestInvitationRole,
  type InvitationGateway,
} from "../../lib/auth/action-core.ts"
import { hashInvitationToken } from "../../lib/auth/invitation-token.ts"
import {
  acceptInvitationFromDb,
  declineInvitationFromDb,
  findInvitationByTokenHashFromDb,
} from "../../lib/auth/invitation-neon.ts"
import { hasPermission } from "../../lib/permissions.ts"
import {
  getPageDraftDocumentFromDb,
  getPageEditorPageFromDb,
  listProfileNamesFromDb,
  listPublicationsForPageFromDb,
  publishPageFromDb,
  rollbackPageFromDb,
  savePageDraftFromDb,
  unpublishPageFromDb,
} from "../../lib/pages/repository.ts"
import {
  createStoreFromDb,
  isStoreSubdomainAvailableFromDb,
  listProductImagePathsInUseFromDb,
  listProductImageRecordsFromDb,
  saveProductFromDb,
  workspaceStorageBytesFromDb,
  getStoreDetailFromDb,
  listStoresFromDb,
  updateStoreSettingsFromDb,
} from "../../lib/stores/repository.ts"
import {
  createStoreSchema,
  PLATFORM_DOMAIN,
  RESERVED_SUBDOMAINS,
  storeSubdomainSchema,
  suggestSubdomain,
} from "../../lib/stores/schema.ts"
import {
  registryHostnameFor,
  isStorefrontHost,
} from "../../lib/storefront/host.ts"
import {
  resolveStorefrontConsentFromDb,
  resolveStorefrontConversionFromDb,
  resolveStorefrontFromDb,
} from "../../lib/storefront/repository.ts"
import {
  getMembershipFromDb,
  getWorkspaceBySlugFromDb,
  listWorkspacesForUserFromDb,
  resolveTenantModeFromDb,
} from "../../lib/tenancy/repository.ts"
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
  revokeInvitationFromDb,
} from "../../lib/workspaces/repository.ts"
import {
  createWorkspaceSchema,
  suggestSlug,
} from "../../lib/workspaces/schema.ts"

const { check, finish } = createChecker()

type Call = { text: string; params: unknown[] }
type Handler = (call: Call) => { rows: unknown[] }

function fakeClient(handler: Handler): {
  client: QueryClient
  calls: Call[]
} {
  const calls: Call[] = []

  const client: QueryClient = {
    async query(text, params) {
      const call = { text, params: params ?? [] }
      calls.push(call)
      return handler(call)
    },
  }

  return { client, calls }
}

function pgError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

function silentErrors<T>(run: () => Promise<T>): Promise<T> {
  const original = console.error
  console.error = () => {}
  return run().finally(() => {
    console.error = original
  })
}

const U1 = "11111111-1111-4111-8111-111111111111"
const U2 = "22222222-2222-4222-8222-222222222222"
const U3 = "33333333-3333-4333-8333-333333333333"
const W1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const W2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const S1 = "d1111111-1111-4111-8111-111111111111"
const P1 = "e1111111-1111-4111-8111-111111111111"

async function main() {
  // -------------------------------------------------------------------------
  // Workspace creation / onboarding
  // -------------------------------------------------------------------------

  const createFake = fakeClient(({ text, params }) => {
    if (text.includes("create_workspace(")) {
      if (params[0] === "Taken") {
        throw pgError("23505", "duplicate key value violates unique constraint")
      }
      if (params[0] === "Limited") {
        throw pgError("22023", "Your plan allows 1 workspace. Upgrade to add more.")
      }
      if (params[0] === "Retired") {
        throw pgError("P0009", "No published plan version for GONE")
      }
      if (params[0] === "Broken") {
        throw pgError("XX000", "boom")
      }
      if (params[0] === "Empty") {
        return { rows: [{}] }
      }
      return { rows: [{ id: W1, name: params[0], slug: params[1] }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const created = await createWorkspaceFromDb(createFake.client, {
    name: "Café Noir",
    slug: "cafe-noir",
    planKey: "STANDARD",
    interval: "YEARLY",
  })
  check(
    "createWorkspace binds name/slug/plan/interval and returns the created slug",
    created.ok &&
      created.slug === "cafe-noir" &&
      createFake.calls[0]?.text ===
        "SELECT * FROM create_workspace($1, $2, $3, $4)" &&
      JSON.stringify(createFake.calls[0]?.params) ===
        JSON.stringify(["Café Noir", "cafe-noir", "STANDARD", "YEARLY"]),
    createFake.calls
  )

  const unique = await createWorkspaceFromDb(createFake.client, {
    name: "Taken",
    slug: "taken",
    planKey: "FREE",
    interval: "MONTHLY",
  })
  const limited = await createWorkspaceFromDb(createFake.client, {
    name: "Limited",
    slug: "limited",
    planKey: "FREE",
    interval: "MONTHLY",
  })
  const retired = await createWorkspaceFromDb(createFake.client, {
    name: "Retired",
    slug: "retired",
    planKey: "GONE",
    interval: "MONTHLY",
  })
  const broken = await createWorkspaceFromDb(createFake.client, {
    name: "Broken",
    slug: "broken",
    planKey: "FREE",
    interval: "MONTHLY",
  })
  const empty = await createWorkspaceFromDb(createFake.client, {
    name: "Empty",
    slug: "empty",
    planKey: "FREE",
    interval: "MONTHLY",
  })
  check(
    "createWorkspace maps unique/plan-limit/no-plan/error/empty outcomes",
    !unique.ok &&
      unique.kind === "unique" &&
      !limited.ok &&
      limited.kind === "plan_limit" &&
      limited.message.includes("Upgrade") &&
      !retired.ok &&
      retired.kind === "no_plan" &&
      !broken.ok &&
      broken.kind === "error" &&
      !empty.ok &&
      empty.kind === "no_slug",
    { unique, limited, retired, broken, empty }
  )

  check(
    "workspace schema accepts onboarding fields, rejects bad slug, and suggests slugs",
    createWorkspaceSchema.safeParse({
      name: "Café Noir",
      slug: "cafe-shop",
      planKey: "STANDARD",
      interval: "YEARLY",
    }).success &&
      !createWorkspaceSchema.safeParse({
        name: "Bad",
        slug: "Bad Slug",
        planKey: "FREE",
        interval: "MONTHLY",
      }).success &&
      suggestSlug("Café Noir") === "cafe-noir" &&
      suggestSlug("日本語") === "workspace",
    suggestSlug("Café Noir")
  )

  const slugFake = fakeClient(({ text, params }) => {
    if (text.includes("workspace_slug_available(")) {
      return { rows: [{ workspace_slug_available: params[0] !== "taken-shop" }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const availableSlug = await isWorkspaceSlugAvailableFromDb(
    slugFake.client,
    "free-shop"
  )
  const takenSlug = await isWorkspaceSlugAvailableFromDb(
    slugFake.client,
    "taken-shop"
  )
  const slugErrorFake = fakeClient(() => {
    throw pgError("XX000", "connection lost")
  })
  let slugErrorThrew = false
  try {
    await isWorkspaceSlugAvailableFromDb(slugErrorFake.client, "free-shop")
  } catch {
    slugErrorThrew = true
  }
  check(
    "workspace slug availability binds the candidate and reports available/taken",
    availableSlug === true &&
      takenSlug === false &&
      slugFake.calls[0]?.text ===
        "SELECT * FROM workspace_slug_available($1)" &&
      slugFake.calls[0]?.params[0] === "free-shop" &&
      slugErrorThrew,
    slugFake.calls
  )

  const allowanceFake = fakeClient(({ text }) => {
    if (text.includes("workspace_creation_allowance(")) {
      return {
        rows: [{ max_workspaces: 3, workspaces_used: 2, can_create: true }],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const allowance = await getWorkspaceAllowanceFromDb(allowanceFake.client)
  const allowanceErrorFake = fakeClient(() => {
    throw pgError("XX000", "boom")
  })
  const allowanceFallback = await silentErrors(() =>
    getWorkspaceAllowanceFromDb(allowanceErrorFake.client)
  )
  check(
    "workspace allowance maps the row and fails open to allowed on error",
    allowance.maxWorkspaces === 3 &&
      allowance.used === 2 &&
      allowance.canCreate === true &&
      allowanceFallback.maxWorkspaces === null &&
      allowanceFallback.used === 0 &&
      allowanceFallback.canCreate === true,
    { allowance, allowanceFallback }
  )

  const planFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.subscriptions s")) {
      if (params[0] !== W1) return { rows: [] }
      return {
        rows: [
          {
            status: "TRIALING",
            current_period_end: new Date("2027-01-24T00:00:00.000Z"),
            version: 2,
            key: "STANDARD",
            name: "Standard",
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const plan = await getPlanSummaryFromDb(planFake.client, W1)
  const planCross = await getPlanSummaryFromDb(planFake.client, W2)
  check(
    "plan summary joins the subscription plan and normalises the period end",
    plan?.planKey === "STANDARD" &&
      plan.planName === "Standard" &&
      plan.planVersion === 2 &&
      plan.status === "TRIALING" &&
      plan.currentPeriodEnd === "2027-01-24T00:00:00.000Z" &&
      planCross === null &&
      planFake.calls[0]?.params[0] === W1,
    { plan, planCross }
  )

  const membersFake = fakeClient(({ text }) => {
    if (text.includes("list_workspace_members(")) {
      return {
        rows: [
          {
            user_id: U1,
            email: "owner@example.bd",
            full_name: "Owner",
            role: "OWNER",
            status: "ACTIVE",
            joined_at: new Date("2026-12-24T10:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("from public.workspace_invitations")) {
      return {
        rows: [
          {
            id: "inv-1",
            email: "staff@example.bd",
            role: "STAFF",
            expires_at: new Date("2027-01-01T00:00:00.000Z"),
            created_at: new Date("2026-12-24T09:00:00.000Z"),
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const members = await listWorkspaceMembersFromDb(membersFake.client, W1)
  const now = new Date("2026-12-24T12:00:00.000Z")
  const invitations = await listPendingInvitationsFromDb(
    membersFake.client,
    W1,
    now
  )
  const invitationsCall = membersFake.calls.find((call) =>
    call.text.includes("from public.workspace_invitations")
  )
  check(
    "workspace members and pending invitations map dates and scope by workspace",
    members.length === 1 &&
      members[0]?.userId === U1 &&
      members[0]?.role === "OWNER" &&
      members[0]?.joinedAt === "2026-12-24T10:00:00.000Z" &&
      invitations.length === 1 &&
      invitations[0]?.expiresAt === "2027-01-01T00:00:00.000Z" &&
      invitations[0]?.createdAt === "2026-12-24T09:00:00.000Z" &&
      invitationsCall?.params[0] === W1 &&
      invitationsCall?.params[1] === now &&
      invitationsCall?.text.includes("accepted_at is null") &&
      invitationsCall?.text.includes("revoked_at is null") &&
      invitationsCall?.text.includes("expires_at > $2"),
    { members, invitations }
  )

  // -------------------------------------------------------------------------
  // Stores: subdomain validation, uniqueness and writes
  // -------------------------------------------------------------------------

  check(
    "reserved subdomains and unsupported currencies are rejected before the database",
    !storeSubdomainSchema.safeParse("admin").success &&
      !storeSubdomainSchema.safeParse("www").success &&
      !storeSubdomainSchema.safeParse("bikry").success &&
      storeSubdomainSchema.safeParse("alpha-shop").success &&
      (RESERVED_SUBDOMAINS as readonly string[]).includes("bikry") &&
      !createStoreSchema.safeParse({
        name: "Shop",
        subdomain: "alpha-shop",
        currency: "USD",
      }).success &&
      createStoreSchema.safeParse({
        name: "Shop",
        subdomain: "alpha-shop",
        currency: "BDT",
      }).success &&
      suggestSubdomain("Café Noir") === "cafe-noir" &&
      PLATFORM_DOMAIN === "bikry.store",
    RESERVED_SUBDOMAINS.length
  )

  const storeFake = fakeClient(({ text, params }) => {
    if (text.includes("create_store(")) {
      if (params[2] === "taken-shop") {
        throw pgError("23505", "duplicate key value violates unique constraint")
      }
      if (params[2] === "limit-shop") {
        throw pgError("P0003", "Usage limit reached")
      }
      if (params[2] === "bad-shop") {
        throw pgError("XX000", "boom")
      }
      return { rows: [{ id: S1, subdomain: params[2], workspace_id: W1 }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const storeCreated = await createStoreFromDb(storeFake.client, {
    workspaceId: W1,
    name: "Alpha Shop",
    subdomain: "alpha-shop",
    currency: "BDT",
  })
  const storeUnique = await createStoreFromDb(storeFake.client, {
    workspaceId: W1,
    name: "Taken",
    subdomain: "taken-shop",
    currency: "BDT",
  })
  const storeLimit = await createStoreFromDb(storeFake.client, {
    workspaceId: W1,
    name: "Limit",
    subdomain: "limit-shop",
    currency: "BDT",
  })
  const storeError = await createStoreFromDb(storeFake.client, {
    workspaceId: W1,
    name: "Bad",
    subdomain: "bad-shop",
    currency: "BDT",
  })
  check(
    "createStore binds workspace/name/subdomain/BDT and maps unique/limit outcomes",
    storeCreated.ok &&
      storeCreated.storeId === S1 &&
      storeCreated.subdomain === "alpha-shop" &&
      storeFake.calls[0]?.text ===
        "SELECT * FROM create_store($1, $2, $3, $4)" &&
      JSON.stringify(storeFake.calls[0]?.params) ===
        JSON.stringify([W1, "Alpha Shop", "alpha-shop", "BDT"]) &&
      !storeUnique.ok &&
      storeUnique.kind === "unique" &&
      !storeLimit.ok &&
      storeLimit.kind === "limit" &&
      !storeError.ok &&
      storeError.kind === "error",
    storeFake.calls
  )

  const subdomainFake = fakeClient(({ text, params }) => {
    if (text.includes("store_subdomain_available(")) {
      return { rows: [{ store_subdomain_available: params[0] !== "taken-shop" }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const freeSubdomain = await isStoreSubdomainAvailableFromDb(
    subdomainFake.client,
    "free-shop"
  )
  const takenSubdomain = await isStoreSubdomainAvailableFromDb(
    subdomainFake.client,
    "taken-shop"
  )
  const subdomainErrorFake = fakeClient(() => {
    throw pgError("XX000", "connection lost")
  })
  let subdomainErrorThrew = false
  try {
    await isStoreSubdomainAvailableFromDb(subdomainErrorFake.client, "free-shop")
  } catch {
    subdomainErrorThrew = true
  }
  check(
    "store subdomain availability binds the candidate and propagates transient errors",
    freeSubdomain === true &&
      takenSubdomain === false &&
      subdomainFake.calls[0]?.text ===
        "SELECT * FROM store_subdomain_available($1)" &&
      subdomainErrorThrew,
    subdomainFake.calls
  )

  const settingsFake = fakeClient(({ text, params }) => {
    if (text.includes("update public.store_settings")) {
      if (params[1] !== W1 || params[0] !== S1) {
        throw pgError("42501", "permission denied")
      }
      return { rows: [{ store_id: S1 }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const settingsOk = await updateStoreSettingsFromDb(settingsFake.client, {
    workspaceId: W1,
    storeId: S1,
    tagline: "Fresh",
    description: null,
    contactEmail: null,
    supportUrl: null,
    seoTitle: null,
    seoDescription: null,
    analyticsConsentMode: "OPTIONAL",
  })
  const settingsDenied = await updateStoreSettingsFromDb(settingsFake.client, {
    workspaceId: W2,
    storeId: S1,
    tagline: "Hijack",
    description: null,
    contactEmail: null,
    supportUrl: null,
    seoTitle: null,
    seoDescription: null,
    analyticsConsentMode: "REQUIRED",
  })
  check(
    "store settings update is scoped to workspace+store and reports denial",
    settingsOk.ok === true &&
      !settingsDenied.ok &&
      settingsDenied.message.includes("permission") &&
      settingsFake.calls[0]?.params[0] === S1 &&
      settingsFake.calls[0]?.params[1] === W1 &&
      settingsFake.calls[0]?.params[2] === "Fresh",
    { settingsOk, settingsDenied }
  )

  const productFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.product_images pi")) {
      return {
        rows: [{ storage_path: `${W1}/img-1.png`, byte_size: "2048" }],
      }
    }
    if (text.includes("from public.product_images")) {
      return { rows: [{ storage_path: `${W1}/img-1.png` }] }
    }
    if (text.includes("workspace_storage_bytes(")) {
      return { rows: [{ workspace_storage_bytes: "157286400" }] }
    }
    if (text.includes("save_product(")) {
      if (params[0] === W2) throw pgError("42501", "permission denied")
      if (params[0] === "bad") throw pgError("22023", "Unknown store")
      return { rows: [{ save_product: P1 }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const imageRecords = await listProductImageRecordsFromDb(
    productFake.client,
    W1,
    S1
  )
  const storageBytes = await workspaceStorageBytesFromDb(productFake.client, W1)
  const imagePaths = await listProductImagePathsInUseFromDb(
    productFake.client,
    W1,
    [`${W1}/img-1.png`]
  )
  const savedProduct = await saveProductFromDb(productFake.client, {
    workspaceId: W1,
    storeId: S1,
    productData: { title: "Shirt" },
    variantsData: [{ name: "M" }],
    addonsData: [],
    imagesData: [{ storage_path: `${W1}/img-1.png` }],
  })
  const savedProductCross = await saveProductFromDb(productFake.client, {
    workspaceId: W2,
    storeId: S1,
    productData: { title: "Hijack" },
    variantsData: [],
    addonsData: [],
    imagesData: [],
  })
  const savedProductInvalid = await saveProductFromDb(productFake.client, {
    workspaceId: "bad",
    storeId: S1,
    productData: { title: "Bad" },
    variantsData: [],
    addonsData: [],
    imagesData: [],
  })
  const saveCall = productFake.calls.find((call) =>
    call.text.includes("save_product(")
  )
  check(
    "product image/storage helpers normalise bigint, scope by store, and save_product binds jsonb",
    imageRecords.length === 1 &&
      imageRecords[0]?.byte_size === 2048 &&
      storageBytes === 157286400 &&
      imagePaths.has(`${W1}/img-1.png`) &&
      savedProduct.ok &&
      !savedProductCross.ok &&
      savedProductCross.code === "42501" &&
      !savedProductInvalid.ok &&
      savedProductInvalid.code === "22023" &&
      typeof saveCall?.params[2] === "string" &&
      JSON.parse(saveCall.params[2] as string).title === "Shirt" &&
      Array.isArray(JSON.parse(saveCall.params[3] as string)) &&
      saveCall?.params[0] === W1 &&
      saveCall?.params[1] === S1,
    { imageRecords, storageBytes, saveCall, savedProductCross }
  )

  const storeListFake = fakeClient(({ text }) => {
    if (text.includes("from public.stores s")) {
      return {
        rows: [
          {
            id: S1,
            name: "Alpha Shop",
            subdomain: "alpha-shop",
            status: "DRAFT",
            currency: "BDT",
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            product_title: "Shirt",
            product_price_minor: 9500,
            product_availability: "AVAILABLE",
          },
        ],
      }
    }
    if (text.includes("from public.domains")) {
      return {
        rows: [
          {
            store_id: S1,
            hostname: "shop.alpha.bd",
            is_canonical: true,
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const stores = await listStoresFromDb(storeListFake.client, W1)
  check(
    "store list joins the store product and canonical hostname, normalising dates",
    stores.length === 1 &&
      stores[0]?.hostname === "shop.alpha.bd" &&
      stores[0]?.productTitle === "Shirt" &&
      stores[0]?.priceMinor === 9500 &&
      stores[0]?.createdAt === "2026-12-24T10:00:00.000Z",
    stores
  )

  const storeDetailFake = fakeClient(({ text, params }) => {
    if (text.startsWith("select * from public.stores")) {
      if (params[0] !== W1 || params[1] !== S1) return { rows: [] }
      return {
        rows: [
          {
            id: S1,
            workspace_id: W1,
            name: "Alpha Shop",
            subdomain: "alpha-shop",
            status: "DRAFT",
            currency: "BDT",
            locale: "en",
            timezone: "Asia/Dhaka",
            created_by: U1,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            updated_at: new Date("2026-12-24T10:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("from public.store_settings")) {
      return {
        rows: [
          {
            store_id: S1,
            workspace_id: W1,
            tagline: null,
            description: null,
            contact_email: null,
            support_url: null,
            seo_title: null,
            seo_description: null,
            branding: {},
            notifications: {},
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            updated_at: new Date("2026-12-24T10:00:00.000Z"),
            analytics_consent_mode: "OPTIONAL",
          },
        ],
      }
    }
    if (text.includes("from public.domains")) {
      return {
        rows: [
          {
            id: "dom-1",
            workspace_id: W1,
            store_id: S1,
            hostname: "alpha-shop.bikry.store",
            type: "SUBDOMAIN",
            status: "ACTIVE",
            is_canonical: true,
            provider_reference: null,
            verified_at: new Date("2026-12-24T10:00:00.000Z"),
            last_checked_at: null,
            last_error: null,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            updated_at: new Date("2026-12-24T10:00:00.000Z"),
            verification_token: null,
            certificate_status: "PENDING",
            activated_at: null,
          },
        ],
      }
    }
    if (text.includes("from public.products")) {
      return {
        rows: [
          {
            id: P1,
            workspace_id: W1,
            store_id: S1,
            title: "Shirt",
            description: null,
            price_minor: 9500,
            compare_at_price_minor: null,
            currency: "BDT",
            availability: "AVAILABLE",
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            updated_at: new Date("2026-12-24T10:00:00.000Z"),
            sku: null,
            summary: null,
            cost_per_item_minor: null,
            track_inventory: false,
            stock_quantity: 0,
            low_stock_threshold: null,
            allow_backorder: false,
            requires_shipping: true,
            weight_grams: null,
            taxable: true,
            meta_title: null,
            meta_description: null,
            updated_by: null,
          },
        ],
      }
    }
    if (text.includes("from public.product_images")) {
      return {
        rows: [
          {
            id: "img-1",
            workspace_id: W1,
            product_id: P1,
            storage_path: `${W1}/${S1}/a.png`,
            alt_text: null,
            position: 0,
            is_primary: true,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            byte_size: "1024",
          },
        ],
      }
    }
    if (text.includes("from public.product_variants")) {
      return { rows: [] }
    }
    if (text.includes("from public.product_addons")) {
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const detail = await getStoreDetailFromDb(storeDetailFake.client, W1, S1)
  const detailCross = await getStoreDetailFromDb(storeDetailFake.client, W2, S1)
  check(
    "store detail assembles settings/domains/product/children and normalises order/timestamps",
    detail !== null &&
      detail.store.created_at === "2026-12-24T10:00:00.000Z" &&
      detail.settings?.store_id === S1 &&
      detail.domains.length === 1 &&
      detail.product?.title === "Shirt" &&
      detail.images.length === 1 &&
      detail.images[0]?.byte_size === 1024 &&
      detailCross === null,
    { detail, detailCross }
  )

  // -------------------------------------------------------------------------
  // Pages: draft save, publish, rollback, unpublish scoping
  // -------------------------------------------------------------------------

  const pageEditorFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.pages p")) {
      if (params[0] !== W1 || params[1] !== S1) return { rows: [] }
      return {
        rows: [
          {
            id: "page-1",
            current_publication_id: "pub-1",
            document: { schemaVersion: 1, sections: [] },
            revision: 1,
            updated_at: new Date("2026-12-24T10:00:00.000Z"),
          },
        ],
      }
    }
    if (text.includes("from public.publications")) {
      return {
        rows: [
          {
            id: "pub-1",
            revision_id: "rev-1",
            sequence: 1,
            kind: "PUBLISH",
            published_at: new Date("2026-12-24T10:05:00.000Z"),
            retired_at: null,
            published_by: U1,
          },
        ],
      }
    }
    if (text.includes("from public.profiles")) {
      return { rows: [{ id: U1, full_name: "Owner" }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const editorPage = await getPageEditorPageFromDb(pageEditorFake.client, W1, S1)
  const editorPageCross = await getPageEditorPageFromDb(
    pageEditorFake.client,
    W2,
    S1
  )
  const publications = await listPublicationsForPageFromDb(
    pageEditorFake.client,
    "page-1"
  )
  const profileNames = await listProfileNamesFromDb(pageEditorFake.client, [U1])
  const pubCall = pageEditorFake.calls.find((call) =>
    call.text.includes("from public.publications")
  )
  check(
    "page editor read maps draft/publication dates and scopes by workspace+store",
    editorPage?.id === "page-1" &&
      editorPage.draft?.revision === 1 &&
      editorPage.draft?.updatedAt === "2026-12-24T10:00:00.000Z" &&
      editorPageCross === null &&
      publications.length === 1 &&
      publications[0]?.kind === "PUBLISH" &&
      publications[0]?.publishedAt === "2026-12-24T10:05:00.000Z" &&
      publications[0]?.retiredAt === null &&
      profileNames.get(U1) === "Owner" &&
      pubCall?.params[0] === "page-1" &&
      pubCall?.text.includes("order by sequence desc") &&
      pubCall?.text.includes("limit 20"),
    { editorPage, editorPageCross, publications }
  )

  const draftDoc = {
    schemaVersion: 1,
    sections: [
      {
        instanceId: "s1",
        component: "hero",
        variant: "split",
        version: 1,
        props: {},
      },
    ],
  }
  const pageWriteFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.page_drafts")) {
      if (params[0] === W2) throw pgError("42501", "permission denied")
      return {
        rows: [{ document: draftDoc, revision: 2 }],
      }
    }
    if (text.includes("save_page_draft(")) {
      if (params[0] === W2) throw pgError("42501", "permission denied")
      if (params[3] === 99) {
        throw pgError(
          "P0011",
          "The page changed elsewhere (expected revision 99, current 2)"
        )
      }
      return { rows: [{ save_page_draft: Number(params[3]) + 1 }] }
    }
    if (text.includes("publish_page(")) {
      if (params[0] === W2) throw pgError("42501", "permission denied")
      if (params[2] === 99) {
        throw pgError(
          "P0011",
          "The page changed elsewhere (expected revision 99, current 2)"
        )
      }
      return { rows: [{ id: "pub-2", sequence: 2 }] }
    }
    if (text.includes("rollback_page(")) {
      if (params[0] === W2) throw pgError("42501", "permission denied")
      if (params[2] === "bad-rev") {
        throw pgError("22023", "That revision does not belong to this page")
      }
      return { rows: [] }
    }
    if (text.includes("unpublish_page(")) {
      if (params[0] === W2) throw pgError("42501", "permission denied")
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })

  const draftSnapshot = await getPageDraftDocumentFromDb(
    pageWriteFake.client,
    W1,
    S1
  )
  let draftCrossThrew = false
  try {
    await getPageDraftDocumentFromDb(pageWriteFake.client, W2, S1)
  } catch {
    draftCrossThrew = true
  }
  const savedDraft = await savePageDraftFromDb(pageWriteFake.client, {
    workspaceId: W1,
    storeId: S1,
    document: draftDoc,
    expectedRevision: 2,
    schemaVersion: 1,
  })
  const savedDraftCross = await savePageDraftFromDb(pageWriteFake.client, {
    workspaceId: W2,
    storeId: S1,
    document: draftDoc,
    expectedRevision: 2,
    schemaVersion: 1,
  })
  const savedDraftConflict = await savePageDraftFromDb(pageWriteFake.client, {
    workspaceId: W1,
    storeId: S1,
    document: draftDoc,
    expectedRevision: 99,
    schemaVersion: 1,
  })
  const saveDraftCall = pageWriteFake.calls.find((call) =>
    call.text.includes("save_page_draft(")
  )
  check(
    "savePageDraft binds JSON document + revision, maps P0011 conflict and denies cross-tenant",
    draftSnapshot?.revision === 2 &&
      draftSnapshot.document === draftDoc &&
      draftCrossThrew &&
      savedDraft.ok &&
      savedDraft.revision === 3 &&
      !savedDraftCross.ok &&
      savedDraftCross.code === "42501" &&
      !savedDraftConflict.ok &&
      savedDraftConflict.code === "P0011" &&
      savedDraftConflict.message.includes("current 2") &&
      saveDraftCall?.text ===
        "SELECT * FROM save_page_draft($1, $2, $3, $4, $5)" &&
      saveDraftCall?.params[0] === W1 &&
      saveDraftCall?.params[1] === S1 &&
      typeof saveDraftCall?.params[2] === "string" &&
      JSON.parse(saveDraftCall.params[2] as string).sections[0].instanceId ===
        "s1" &&
      saveDraftCall?.params[3] === 2 &&
      saveDraftCall?.params[4] === 1,
    { draftSnapshot, savedDraft, savedDraftCross, savedDraftConflict, saveDraftCall }
  )

  const published = await publishPageFromDb(pageWriteFake.client, {
    workspaceId: W1,
    storeId: S1,
    expectedRevision: 2,
  })
  const publishCross = await publishPageFromDb(pageWriteFake.client, {
    workspaceId: W2,
    storeId: S1,
    expectedRevision: 2,
  })
  const publishConflict = await publishPageFromDb(pageWriteFake.client, {
    workspaceId: W1,
    storeId: S1,
    expectedRevision: 99,
  })
  const publishCall = pageWriteFake.calls.find((call) =>
    call.text.includes("publish_page(")
  )
  check(
    "publishPage returns publication id/sequence, maps P0011, and scopes to workspace+store",
    published.ok &&
      published.publication.id === "pub-2" &&
      published.publication.sequence === 2 &&
      !publishCross.ok &&
      publishCross.code === "42501" &&
      !publishConflict.ok &&
      publishConflict.code === "P0011" &&
      publishCall?.text ===
        "SELECT * FROM publish_page($1, $2, $3)" &&
      publishCall?.params[0] === W1 &&
      publishCall?.params[1] === S1 &&
      publishCall?.params[2] === 2,
    { published, publishCross, publishConflict }
  )

  const rolled = await rollbackPageFromDb(pageWriteFake.client, {
    workspaceId: W1,
    storeId: S1,
    revisionId: "rev-1",
  })
  const rolledBad = await rollbackPageFromDb(pageWriteFake.client, {
    workspaceId: W1,
    storeId: S1,
    revisionId: "bad-rev",
  })
  const rolledCross = await rollbackPageFromDb(pageWriteFake.client, {
    workspaceId: W2,
    storeId: S1,
    revisionId: "rev-1",
  })
  const unpublished = await unpublishPageFromDb(pageWriteFake.client, {
    workspaceId: W1,
    storeId: S1,
  })
  const unpublishedCross = await unpublishPageFromDb(pageWriteFake.client, {
    workspaceId: W2,
    storeId: S1,
  })
  const rollbackCall = pageWriteFake.calls.find((call) =>
    call.text.includes("rollback_page(")
  )
  const unpublishCall = pageWriteFake.calls.find((call) =>
    call.text.includes("unpublish_page(")
  )
  check(
    "rollback/unpublish bind workspace+store, map 22023, and deny cross-tenant",
    rolled.ok &&
      !rolledBad.ok &&
      rolledBad.code === "22023" &&
      !rolledCross.ok &&
      rolledCross.code === "42501" &&
      unpublished.ok &&
      !unpublishedCross.ok &&
      unpublishedCross.code === "42501" &&
      rollbackCall?.params[0] === W1 &&
      rollbackCall?.params[1] === S1 &&
      rollbackCall?.params[2] === "rev-1" &&
      unpublishCall?.params[0] === W1 &&
      unpublishCall?.params[1] === S1,
    { rolled, rolledBad, rolledCross, unpublished, unpublishedCross }
  )

  check(
    "role permissions separate publishing from staff and billing from admin",
    hasPermission("OWNER", "page.publish") &&
      hasPermission("ADMIN", "page.publish") &&
      !hasPermission("STAFF", "page.publish") &&
      !hasPermission("STAFF", "page.edit") &&
      !hasPermission("STAFF", "store.create") &&
      hasPermission("ADMIN", "store.create") &&
      !hasPermission("ADMIN", "billing.manage") &&
      hasPermission("OWNER", "billing.manage")
  )

  // -------------------------------------------------------------------------
  // Storefront resolution: host, subdomain, custom domain
  // -------------------------------------------------------------------------

  const env = process.env as Record<string, string | undefined>
  const originalNodeEnv = env.NODE_ENV
  env.NODE_ENV = "development"
  try {
    check(
      "storefront host translation maps dev subdomains and leaves custom domains intact",
      registryHostnameFor("alpha-shop.localhost") ===
        "alpha-shop.bikry.store" &&
        registryHostnameFor("alpha-shop.bikry.store") ===
          "alpha-shop.bikry.store" &&
        registryHostnameFor("shop.alpha.bd") === "shop.alpha.bd" &&
        isStorefrontHost("alpha-shop.bikry.store") &&
        isStorefrontHost("shop.alpha.bd") &&
        !isStorefrontHost("app.bikry.store") &&
        !isStorefrontHost("localhost"),
      registryHostnameFor("alpha-shop.localhost")
    )
  } finally {
    if (originalNodeEnv === undefined) {
      delete env.NODE_ENV
    } else {
      env.NODE_ENV = originalNodeEnv
    }
  }

  const resolveRow = (hostname: string) => ({
    store_id: S1,
    workspace_id: W1,
    store_name: "Alpha Shop",
    store_subdomain: "alpha-shop",
    store_currency: "BDT",
    canonical_hostname: "alpha-shop.bikry.store",
    publication_id: "pub-2",
    document: draftDoc,
    schema_version: 1,
    settings: {
      tagline: null,
      description: null,
      contactEmail: null,
      supportUrl: null,
      seoTitle: null,
      seoDescription: null,
    },
    product: {
      title: "Shirt",
      summary: null,
      description: null,
      priceMinor: 9500,
      compareAtPriceMinor: null,
      currency: "BDT",
      availability: "AVAILABLE",
    },
    images: [],
    variants: [],
    hostname,
  })
  const storefrontFake = fakeClient(({ text, params }) => {
    if (text.includes("resolve_storefront(")) {
      if (params[0] === "alpha-shop.bikry.store" || params[0] === "shop.alpha.bd") {
        return { rows: [resolveRow(params[0] as string)] }
      }
      return { rows: [] }
    }
    if (text.includes("resolve_storefront_conversion(")) {
      return { rows: [{ pixel_id: "12345", consent_mode: "REQUIRED" }] }
    }
    if (text.includes("resolve_storefront_consent(")) {
      return { rows: [{ resolve_storefront_consent: "REQUIRED" }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const subdomainResolution = await resolveStorefrontFromDb(
    storefrontFake.client,
    "alpha-shop.bikry.store"
  )
  const customDomainResolution = await resolveStorefrontFromDb(
    storefrontFake.client,
    "shop.alpha.bd"
  )
  const unknownResolution = await resolveStorefrontFromDb(
    storefrontFake.client,
    "unknown.bikry.store"
  )
  const conversion = await resolveStorefrontConversionFromDb(
    storefrontFake.client,
    "alpha-shop.bikry.store"
  )
  const consent = await resolveStorefrontConsentFromDb(
    storefrontFake.client,
    "alpha-shop.bikry.store"
  )
  check(
    "storefront resolver binds the hostname and resolves subdomain/custom domain rows",
    subdomainResolution?.store_id === S1 &&
      subdomainResolution.workspace_id === W1 &&
      subdomainResolution.publication_id === "pub-2" &&
      subdomainResolution.store_currency === "BDT" &&
      customDomainResolution?.store_id === S1 &&
      customDomainResolution.canonical_hostname === "alpha-shop.bikry.store" &&
      unknownResolution === null &&
      conversion?.pixel_id === "12345" &&
      conversion.consent_mode === "REQUIRED" &&
      consent === "REQUIRED" &&
      storefrontFake.calls[0]?.text ===
        "SELECT * FROM resolve_storefront($1)" &&
      storefrontFake.calls[0]?.params[0] === "alpha-shop.bikry.store" &&
      storefrontFake.calls[1]?.params[0] === "shop.alpha.bd",
    storefrontFake.calls
  )

  // -------------------------------------------------------------------------
  // Tenancy router authorization
  // -------------------------------------------------------------------------

  const membershipFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.workspace_memberships")) {
      if (params[0] === W1 && params[1] === U1) {
        return {
          rows: [{ workspace_id: W1, role: "OWNER", status: "ACTIVE" }],
        }
      }
      if (params[0] === W1 && params[1] === U2) {
        return {
          rows: [{ workspace_id: W1, role: "STAFF", status: "INVITED" }],
        }
      }
      if (params[0] === W1 && params[1] === U3) {
        throw pgError("57014", "statement timeout")
      }
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const ownerMembership = await getMembershipFromDb(membershipFake.client, W1, U1)
  const invitedMembership = await getMembershipFromDb(
    membershipFake.client,
    W1,
    U2
  )
  const adminOnNoMembership = await getMembershipFromDb(
    membershipFake.client,
    W1,
    U3
  )
  check(
    "membership lookup returns ACTIVE members only, denies non-members, and never consults platform admin rows",
    ownerMembership?.role === "OWNER" &&
      ownerMembership.status === "ACTIVE" &&
      invitedMembership === null &&
      adminOnNoMembership === null &&
      membershipFake.calls[0]?.params[0] === W1 &&
      membershipFake.calls[0]?.params[1] === U1 &&
      membershipFake.calls.every(
        (call) =>
          !call.text.includes("platform_admins") &&
          !call.text.includes("auth_users")
      ),
    { ownerMembership, invitedMembership, adminOnNoMembership }
  )

  const workspacesFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.workspace_memberships m")) {
      if (params[0] !== U1) return { rows: [] }
      return {
        rows: [
          {
            id: W1,
            name: "Alpha",
            slug: "alpha",
            status: "ACTIVE",
            suspended_at: null,
            suspended_reason: null,
            timezone: "Asia/Dhaka",
            created_by: U1,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            updated_at: new Date("2026-12-24T10:00:00.000Z"),
            role: "OWNER",
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const userWorkspaces = await listWorkspacesForUserFromDb(
    workspacesFake.client,
    U1
  )
  const otherWorkspaces = await listWorkspacesForUserFromDb(
    workspacesFake.client,
    U2
  )
  check(
    "listWorkspacesForUser orders active memberships and normalises workspace dates",
    userWorkspaces.length === 1 &&
      userWorkspaces[0]?.slug === "alpha" &&
      userWorkspaces[0]?.role === "OWNER" &&
      userWorkspaces[0]?.created_at === "2026-12-24T10:00:00.000Z" &&
      otherWorkspaces.length === 0 &&
      workspacesFake.calls[0]?.text.includes("m.status = 'ACTIVE'") &&
      workspacesFake.calls[0]?.text.includes(
        "order by m.created_at desc"
      ),
    { userWorkspaces, otherWorkspaces }
  )

  const workspaceBySlugFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.workspaces")) {
      if (params[0] !== "alpha") return { rows: [] }
      return {
        rows: [
          {
            id: W1,
            name: "Alpha",
            slug: "alpha",
            status: "ACTIVE",
            suspended_at: new Date("2026-12-24T10:00:00.000Z"),
            suspended_reason: null,
            timezone: "Asia/Dhaka",
            created_by: U1,
            created_at: new Date("2026-12-24T10:00:00.000Z"),
            updated_at: new Date("2026-12-24T10:00:00.000Z"),
          },
        ],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const workspaceBySlug = await getWorkspaceBySlugFromDb(
    workspaceBySlugFake.client,
    "alpha"
  )
  const missingWorkspace = await getWorkspaceBySlugFromDb(
    workspaceBySlugFake.client,
    "missing"
  )
  check(
    "getWorkspaceBySlug binds the slug and normalises nullable timestamps",
    workspaceBySlug?.id === W1 &&
      workspaceBySlug.suspended_at === "2026-12-24T10:00:00.000Z" &&
      missingWorkspace === null &&
      workspaceBySlugFake.calls[0]?.params[0] === "alpha"
  )

  const tenantModeFake = fakeClient(({ text, params }) => {
    if (text.includes("from public.tenant_databases")) {
      if (params[0] === W1) return { rows: [{ storage_mode: "DEDICATED" }] }
      if (params[0] === W2) return { rows: [{ storage_mode: "SHARED" }] }
      return { rows: [] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const tenantModeFakeError = fakeClient(() => {
    throw pgError("XX000", "boom")
  })
  const dedicated = await resolveTenantModeFromDb(tenantModeFake.client, W1)
  const shared = await resolveTenantModeFromDb(tenantModeFake.client, W2)
  const missingMode = await resolveTenantModeFromDb(
    tenantModeFake.client,
    "missing"
  )
  const modeFallback = await resolveTenantModeFromDb(
    tenantModeFakeError.client,
    W1
  )
  check(
    "tenant registry resolves SHARED/DEDICATED and falls back to SHARED",
    dedicated === "DEDICATED" &&
      shared === "SHARED" &&
      missingMode === "SHARED" &&
      modeFallback === "SHARED" &&
      tenantModeFake.calls[0]?.text.includes("tenant_databases")
  )

  const suspensionFake = fakeClient(({ text }) => {
    if (text.includes("workspace_access_state(")) {
      return {
        rows: [
          {
            workspace_id: W1,
            status: "SUSPENDED",
            suspended_reason: "Payment abuse",
          },
        ],
      }
    }
    if (text.includes("workspace_suspensions(")) {
      return {
        rows: [{ slug: "alpha", suspended_reason: "Payment abuse" }],
      }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const accessState = await getWorkspaceAccessStateFromDb(
    suspensionFake.client,
    "alpha"
  )
  const suspended = await listSuspendedWorkspacesFromDb(suspensionFake.client)
  check(
    "workspace suspension reads use the control-plane RPCs and map the reason",
    accessState?.workspaceId === W1 &&
      accessState.status === "SUSPENDED" &&
      accessState.suspendedReason === "Payment abuse" &&
      suspended.length === 1 &&
      suspended[0]?.slug === "alpha" &&
      suspended[0]?.suspendedReason === "Payment abuse" &&
      suspensionFake.calls[0]?.params[0] === "alpha",
    { accessState, suspended }
  )

  // -------------------------------------------------------------------------
  // Invitations: email match, expiry, role preservation, DB gateway
  // -------------------------------------------------------------------------

  const token = "invite-token-1"
  const tokenHash = hashInvitationToken(token)
  const invitationId = "f1111111-1111-4111-8111-111111111111"
  const liveInvitation = {
    id: invitationId,
    workspace_id: W1,
    workspace_name: "Alpha",
    workspace_slug: "alpha",
    role: "ADMIN",
    email: "invitee@example.bd",
    inviter_name: "Owner",
    expires_at: new Date("2027-01-01T00:00:00.000Z"),
    accepted_at: null,
    revoked_at: null,
  }

  function invitationFake(options: {
    invitation?: typeof liveInvitation | null
    existingRole?: string | null
    claimSucceeds?: boolean
    declineSucceeds?: boolean
    failOn?: string
  } = {}) {
    const state = {
      acceptedAt: null as string | null,
      revokedAt: null as string | null,
    }
    const invitation =
      "invitation" in options ? options.invitation : liveInvitation

    return fakeClient(({ text, params }) => {
      if (options.failOn && text.includes(options.failOn)) {
        throw pgError("XX000", "boom")
      }
      if (text.includes("from public.workspace_invitations i")) {
        if (!invitation || params[0] !== tokenHash) return { rows: [] }
        return {
          rows: [
            {
              ...invitation,
              accepted_at: state.acceptedAt
                ? new Date(state.acceptedAt)
                : invitation.accepted_at,
              revoked_at: state.revokedAt
                ? new Date(state.revokedAt)
                : invitation.revoked_at,
            },
          ],
        }
      }
      if (text.includes("update public.workspace_invitations") && text.includes("set accepted_at")) {
        const nowIso = params[1] as string
        const claimed =
          options.claimSucceeds !== false &&
          invitation !== null &&
          invitation !== undefined &&
          nowIso < invitation.expires_at.toISOString()
        if (!claimed) return { rows: [] }
        state.acceptedAt = nowIso
        return { rows: [{ id: params[0] }] }
      }
      if (text.includes("update public.workspace_invitations") && text.includes("set revoked_at")) {
        const declined = options.declineSucceeds !== false
        if (!declined) return { rows: [] }
        state.revokedAt = params[1] as string
        return { rows: [{ id: params[0] }] }
      }
      if (text.includes("from public.workspace_memberships")) {
        return {
          rows: options.existingRole
            ? [{ role: options.existingRole }]
            : [],
        }
      }
      if (text.includes("insert into public.workspace_memberships")) {
        return { rows: [] }
      }
      throw new Error(`unexpected SQL: ${text}`)
    })
  }

  const lookupFake = invitationFake()
  const lookup = await findInvitationByTokenHashFromDb(
    lookupFake.client,
    tokenHash
  )
  const lookupMissingFake = invitationFake({ invitation: null })
  const lookupMissing = await findInvitationByTokenHashFromDb(
    lookupMissingFake.client,
    tokenHash
  )
  check(
    "invitation lookup binds the token hash and normalises pg dates",
    lookup?.id === invitationId &&
      lookup.workspaceId === W1 &&
      lookup.workspaceName === "Alpha" &&
      lookup.workspaceSlug === "alpha" &&
      lookup.role === "ADMIN" &&
      lookup.inviterName === "Owner" &&
      lookup.expiresAt instanceof Date &&
      lookup.expiresAt.toISOString() === "2027-01-01T00:00:00.000Z" &&
      lookup.acceptedAt === null &&
      lookup.revokedAt === null &&
      lookupMissing === null &&
      lookupFake.calls[0]?.params[0] === tokenHash &&
      lookupFake.calls[0]?.text.includes("where i.token_hash = $1"),
    { lookup, lookupMissing }
  )

  const nowBeforeExpiry = new Date("2026-12-24T12:00:00.000Z")
  const wrongEmailFake = invitationFake()
  const wrongEmailGateway: InvitationGateway = {
    findInvitationByTokenHash: (hash) =>
      findInvitationByTokenHashFromDb(wrongEmailFake.client, hash),
    acceptInvitation: (input) =>
      acceptInvitationFromDb(wrongEmailFake.client, input),
    declineInvitation: (input) =>
      declineInvitationFromDb(wrongEmailFake.client, input),
  }
  const wrongAccept = await acceptInvitationForUser({
    gateway: wrongEmailGateway,
    user: { id: U2, email: "intruder@example.bd" },
    token,
    now: nowBeforeExpiry,
  })
  const wrongDecline = await declineInvitationForUser({
    gateway: wrongEmailGateway,
    user: { id: U2, email: "intruder@example.bd" },
    token,
    now: nowBeforeExpiry,
  })
  check(
    "an invitation cannot be accepted or declined by another email address",
    !wrongAccept.ok &&
      !wrongDecline.ok &&
      wrongAccept.error.includes("email address") &&
      wrongDecline.error.includes("email address") &&
      wrongEmailFake.calls.every(
        (call) =>
          !call.text.includes("set accepted_at") &&
          !call.text.includes("set revoked_at") &&
          !call.text.includes("insert into public.workspace_memberships")
      ),
    { wrongAccept, wrongDecline, calls: wrongEmailFake.calls }
  )

  const expiredInvitation = {
    ...liveInvitation,
    expires_at: new Date("2026-12-01T00:00:00.000Z"),
  }
  const expiredFake = invitationFake({ invitation: expiredInvitation })
  const expiredGateway: InvitationGateway = {
    findInvitationByTokenHash: (hash) =>
      findInvitationByTokenHashFromDb(expiredFake.client, hash),
    acceptInvitation: (input) =>
      acceptInvitationFromDb(expiredFake.client, input),
    declineInvitation: (input) =>
      declineInvitationFromDb(expiredFake.client, input),
  }
  const expiredAccept = await acceptInvitationForUser({
    gateway: expiredGateway,
    user: { id: U2, email: "invitee@example.bd" },
    token,
    now: nowBeforeExpiry,
  })
  check(
    "an expired invitation is refused and never claims or writes membership",
    !expiredAccept.ok &&
      expiredAccept.error.includes("invalid or has expired") &&
      expiredFake.calls.every(
        (call) =>
          !call.text.includes("set accepted_at") &&
          !call.text.includes("insert into public.workspace_memberships")
      ),
    { expiredAccept, calls: expiredFake.calls }
  )

  const acceptFake = invitationFake({ existingRole: "STAFF" })
  const acceptGateway: InvitationGateway = {
    findInvitationByTokenHash: (hash) =>
      findInvitationByTokenHashFromDb(acceptFake.client, hash),
    acceptInvitation: (input) => acceptInvitationFromDb(acceptFake.client, input),
    declineInvitation: (input) =>
      declineInvitationFromDb(acceptFake.client, input),
  }
  const accepted = await acceptInvitationForUser({
    gateway: acceptGateway,
    user: { id: U2, email: "invitee@example.bd" },
    token,
    now: nowBeforeExpiry,
  })
  const claimCall = acceptFake.calls.find((call) =>
    call.text.includes("set accepted_at")
  )
  const upsertCall = acceptFake.calls.find((call) =>
    call.text.includes("insert into public.workspace_memberships")
  )
  check(
    "a matching live invitation is claimed and the membership role is promoted",
    accepted.ok &&
      accepted.data.workspaceId === W1 &&
      claimCall?.params[0] === invitationId &&
      claimCall?.params[1] === nowBeforeExpiry.toISOString() &&
      claimCall?.text.includes("and expires_at > $2") &&
      upsertCall?.params[0] === W1 &&
      upsertCall?.params[1] === U2 &&
      upsertCall?.params[2] === "ADMIN" &&
      upsertCall?.text.includes("on conflict (workspace_id, user_id) do update"),
    { accepted, claimCall, upsertCall }
  )

  check(
    "role promotion never lowers an existing workspace role",
    highestInvitationRole("OWNER", "STAFF") === "OWNER" &&
      highestInvitationRole("ADMIN", "STAFF") === "ADMIN" &&
      highestInvitationRole("STAFF", "ADMIN") === "ADMIN" &&
      highestInvitationRole(null, "STAFF") === "STAFF"
  )

  const declineFake = invitationFake()
  const declined = await declineInvitationForUser({
    gateway: {
      findInvitationByTokenHash: (hash) =>
        findInvitationByTokenHashFromDb(declineFake.client, hash),
      acceptInvitation: (input) =>
        acceptInvitationFromDb(declineFake.client, input),
      declineInvitation: (input) =>
        declineInvitationFromDb(declineFake.client, input),
    },
    user: { id: U2, email: "invitee@example.bd" },
    token,
    now: nowBeforeExpiry,
  })
  const declineCall = declineFake.calls.find((call) =>
    call.text.includes("set revoked_at")
  )
  check(
    "declining a matching live invitation revokes it and stops a later accept",
    declined.ok &&
      declineCall?.params[0] === invitationId &&
      declineCall?.params[1] === nowBeforeExpiry.toISOString() &&
      (await findInvitationByTokenHashFromDb(
        declineFake.client,
        tokenHash
      ))?.revokedAt instanceof Date,
    { declined, declineCall }
  )

  const claimInvalidFake = invitationFake({ claimSucceeds: false })
  const claimInvalid = await acceptInvitationFromDb(claimInvalidFake.client, {
    invitationId,
    workspaceId: W1,
    userId: U2,
    role: "STAFF",
    now: nowBeforeExpiry,
  })
  const claimInvalidWithExpired = await acceptInvitationFromDb(
    invitationFake({ invitation: expiredInvitation }).client,
    {
      invitationId,
      workspaceId: W1,
      userId: U2,
      role: "STAFF",
      now: nowBeforeExpiry,
    }
  )
  const declineInvalid = await declineInvitationFromDb(
    invitationFake({ declineSucceeds: false }).client,
    { invitationId, now: nowBeforeExpiry }
  )
  check(
    "claim/decline that update no row return invalid without touching membership",
    claimInvalid.ok === false &&
      claimInvalid.reason === "invalid" &&
      claimInvalidWithExpired.ok === false &&
      claimInvalidWithExpired.reason === "invalid" &&
      declineInvalid.ok === false &&
      declineInvalid.reason === "invalid"
  )

  const failingAcceptFake = invitationFake({ failOn: "insert into public.workspace_memberships" })
  let acceptErrorThrew = false
  try {
    await acceptInvitationFromDb(failingAcceptFake.client, {
      invitationId,
      workspaceId: W1,
      userId: U2,
      role: "STAFF",
      now: nowBeforeExpiry,
    })
  } catch {
    acceptErrorThrew = true
  }
  check(
    "a membership write failure propagates so the transaction rolls back the claim",
    acceptErrorThrew === true
  )

  const insertFake = fakeClient(({ text, params }) => {
    if (text.includes("insert into public.workspace_invitations")) {
      if (params[1] === "taken@example.bd") {
        throw pgError("23505", "duplicate key value violates unique constraint")
      }
      return { rows: [{ id: invitationId }] }
    }
    if (text.includes("update public.workspace_invitations")) {
      return { rows: [{ id: params[0] }] }
    }
    throw new Error(`unexpected SQL: ${text}`)
  })
  const inserted = await insertInvitationFromDb(insertFake.client, {
    workspaceId: W1,
    email: "new@example.bd",
    role: "STAFF",
    tokenHash,
    invitedBy: U1,
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
  })
  const insertedDuplicate = await insertInvitationFromDb(insertFake.client, {
    workspaceId: W1,
    email: "taken@example.bd",
    role: "STAFF",
    tokenHash,
    invitedBy: U1,
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
  })
  const revoked = await revokeInvitationFromDb(
    insertFake.client,
    W1,
    invitationId,
    new Date("2026-12-24T12:00:00.000Z")
  )
  const insertCall = insertFake.calls[0]
  check(
    "invitation insert/revoke bind tenant fields and map unique conflicts",
    inserted.ok &&
      inserted.id === invitationId &&
      !insertedDuplicate.ok &&
      insertedDuplicate.code === "23505" &&
      revoked.ok &&
      insertCall?.params[0] === W1 &&
      insertCall?.params[1] === "new@example.bd" &&
      insertCall?.params[2] === "STAFF" &&
      insertCall?.params[3] === tokenHash &&
      insertCall?.params[4] === U1 &&
      insertCall?.params[5] instanceof Date
  )

  finish("core-tenant")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
