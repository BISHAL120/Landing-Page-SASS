/**
 * Store creation tests.
 *
 * The store limit is the first plan limit a merchant actually spends money on,
 * so the cases that matter are the ones that could hand out a free store or
 * silently burn a slot: global subdomain uniqueness, role enforcement, and
 * concurrent creation against the last available slot.
 *
 *   pnpm test:stores
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js"

import { createChecker, loadTestConfig } from "../helpers/env.ts"
import { PLATFORM_DOMAIN } from "../../lib/stores/schema.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "store-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
}

async function createFixture(name: string): Promise<Fixture> {
  const email = `store-${name}-${RUN_ID}@example.com`

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: `${name} Tester` },
  })

  if (error || !created.user) {
    throw new Error(`could not create ${name}: ${error?.message}`)
  }

  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  })

  if (signInError) {
    throw new Error(`could not sign in ${name}: ${signInError.message}`)
  }

  const { data: workspace, error: workspaceError } = await client.rpc(
    "create_workspace",
    {
      workspace_name: `${name} Workspace`,
      workspace_slug: `${name}-store-${RUN_ID}`,
    }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  return { userId: created.user.id, client, workspaceId: workspace.id }
}

/**
 * Creates a store.
 *
 * `targetWorkspaceId` defaults to the fixture's own workspace, but authorization
 * cases must point at *another* workspace: a fixture is always OWNER of its own,
 * so testing "STAFF cannot create" against it would pass for the wrong reason.
 */
async function createStore(
  fixture: Fixture,
  subdomain: string,
  name = "Test Store",
  targetWorkspaceId?: string
) {
  return fixture.client.rpc("create_store", {
    target_workspace_id: targetWorkspaceId ?? fixture.workspaceId,
    store_name: name,
    store_subdomain: subdomain,
  })
}

async function main() {
  console.log(`Store test (${config.target})\n`)

  let owner: Fixture | undefined
  let staff: Fixture | undefined
  let outsider: Fixture | undefined

  try {
    owner = await createFixture("owner")
    staff = await createFixture("staff")
    outsider = await createFixture("outsider")

    const workspaceId = owner.workspaceId

    // -----------------------------------------------------------------------
    // Creation
    // -----------------------------------------------------------------------

    const { data: store, error: createError } = await createStore(
      owner,
      `main-${RUN_ID}`,
      "Main Store"
    )

    check("a workspace can create a store", !createError && !!store, {
      error: createError?.message,
    })

    check(
      "the store starts as a DRAFT",
      store?.status === "DRAFT",
      store?.status
    )

    // Everything that must exist alongside the store, or the dashboard has a
    // half-built record it cannot repair.
    const { data: settings } = await admin
      .from("store_settings")
      .select("store_id")
      .eq("store_id", store?.id ?? "")

    check(
      "creation also writes the store's settings row",
      settings?.length === 1,
      settings
    )

    const { data: domains } = await admin
      .from("domains")
      .select("hostname, type, status, is_canonical")
      .eq("store_id", store?.id ?? "")

    check(
      "creation also maps the platform subdomain as canonical",
      domains?.length === 1 &&
        domains[0].hostname === `main-${RUN_ID}.${PLATFORM_DOMAIN}` &&
        domains[0].type === "SUBDOMAIN" &&
        domains[0].status === "ACTIVE" &&
        domains[0].is_canonical === true,
      domains
    )

    const { data: usage } = await owner.client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "stores.max",
    })

    check(
      "creating a store consumes exactly one slot",
      usage?.[0]?.used === 1 && usage?.[0]?.reserved === 0,
      usage?.[0]
    )

    // -----------------------------------------------------------------------
    // Plan limit (Free allows one store)
    // -----------------------------------------------------------------------

    const { error: secondError } = await createStore(
      owner,
      `second-${RUN_ID}`,
      "Second Store"
    )

    check(
      "the second store is refused on the Free plan",
      secondError?.code === "P0003",
      { code: secondError?.code, message: secondError?.message }
    )

    const { data: afterRefusal } = await owner.client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "stores.max",
    })

    check(
      "the refusal does not leak or burn a slot",
      afterRefusal?.[0]?.used === 1 && afterRefusal?.[0]?.reserved === 0,
      afterRefusal?.[0]
    )

    const { data: storesInWorkspace } = await owner.client
      .from("stores")
      .select("id")
      .eq("workspace_id", workspaceId)

    check(
      "the refused store was not created",
      storesInWorkspace?.length === 1,
      storesInWorkspace
    )

    // -----------------------------------------------------------------------
    // Subdomain uniqueness is global, not per workspace
    // -----------------------------------------------------------------------

    // The outsider has their own workspace and its own store slot, but the same
    // subdomain must still be unavailable.
    const { error: collisionError } = await createStore(
      outsider,
      `main-${RUN_ID}`,
      "Impostor"
    )

    check(
      "a subdomain taken in another workspace is refused",
      collisionError?.code === "23505",
      { code: collisionError?.code, message: collisionError?.message }
    )

    const { data: outsiderUsage } = await outsider.client.rpc("get_usage", {
      target_workspace_id: outsider.workspaceId,
      target_resource_key: "stores.max",
    })

    check(
      "a refused collision does not consume the other workspace's slot",
      outsiderUsage?.[0]?.used === 0,
      outsiderUsage?.[0]
    )

    const { data: available } = await outsider.client.rpc(
      "store_subdomain_available",
      { candidate_subdomain: `main-${RUN_ID}` }
    )
    const { data: alsoAvailable } = await outsider.client.rpc(
      "store_subdomain_available",
      { candidate_subdomain: `free-${RUN_ID}` }
    )

    check(
      "subdomain availability reports taken and free correctly",
      available === false && alsoAvailable === true,
      { available, alsoAvailable }
    )

    // -----------------------------------------------------------------------
    // Authorization
    // -----------------------------------------------------------------------

    // STAFF holds no store.create permission (see lib/permissions.ts). Pointed
    // at the owner's workspace, where they are STAFF - not at their own, where
    // they are an owner.
    await admin.from("workspace_memberships").insert({
      workspace_id: workspaceId,
      user_id: staff!.userId,
      role: "STAFF",
      status: "ACTIVE",
    })

    const { error: staffError } = await createStore(
      staff,
      `staff-${RUN_ID}`,
      "Staff Store",
      workspaceId
    )

    check("STAFF cannot create a store", staffError?.code === "42501", {
      code: staffError?.code,
      message: staffError?.message,
    })

    const { error: outsiderError } = await createStore(
      outsider,
      `outsider-${RUN_ID}`,
      "Outsider Store",
      workspaceId
    )

    check(
      "a non-member cannot create a store in someone else's workspace",
      outsiderError?.code === "42501",
      { code: outsiderError?.code, message: outsiderError?.message }
    )

    // Neither refusal should have consumed a slot in the owner's workspace.
    const { data: afterRefusals } = await owner.client.rpc("get_usage", {
      target_workspace_id: workspaceId,
      target_resource_key: "stores.max",
    })

    check(
      "refused stores consumed no slots in the target workspace",
      afterRefusals?.[0]?.used === 1,
      afterRefusals?.[0]
    )

    // -----------------------------------------------------------------------
    // Invalid input
    // -----------------------------------------------------------------------

    const { error: badSubdomain } = await createStore(owner, "Bad_Subdomain!")

    check("an invalid subdomain is rejected", badSubdomain?.code === "22023", {
      code: badSubdomain?.code,
      message: badSubdomain?.message,
    })

    // -----------------------------------------------------------------------
    // Concurrency: the last slot cannot be handed out twice
    // -----------------------------------------------------------------------

    // Give `outsider` a fresh workspace so it has exactly one slot available,
    // then race two creations at it.
    const { data: raceWorkspace } = await outsider.client.rpc(
      "create_workspace",
      {
        workspace_name: "Race Workspace",
        workspace_slug: `race-${RUN_ID}`,
      }
    )

    const raceResults = await Promise.all(
      ["a", "b"].map((suffix) =>
        outsider!.client.rpc("create_store", {
          target_workspace_id: raceWorkspace!.id,
          store_name: `Race ${suffix}`,
          store_subdomain: `race-${suffix}-${RUN_ID}`,
        })
      )
    )

    const winners = raceResults.filter((result) => !result.error)

    check(
      "concurrent store creation cannot exceed the limit",
      winners.length === 1,
      {
        winners: winners.length,
        errors: raceResults.map((r) => r.error?.code),
      }
    )

    const { data: raceUsage } = await outsider.client.rpc("get_usage", {
      target_workspace_id: raceWorkspace!.id,
      target_resource_key: "stores.max",
    })

    check(
      "the raced workspace is left with exactly one consumed slot",
      raceUsage?.[0]?.used === 1 && raceUsage?.[0]?.reserved === 0,
      raceUsage?.[0]
    )

    // -----------------------------------------------------------------------
    // Tenant isolation on the new tables
    // -----------------------------------------------------------------------

    const { data: stolenStore } = await outsider.client
      .from("stores")
      .select("id, name")
      .eq("id", store?.id ?? "")

    check(
      "a non-member cannot read another workspace's store",
      stolenStore?.length === 0,
      stolenStore
    )

    const { data: stolenDomain } = await outsider.client
      .from("domains")
      .select("hostname")
      .eq("store_id", store?.id ?? "")

    check(
      "a non-member cannot read another workspace's domains",
      stolenDomain?.length === 0,
      stolenDomain
    )

    const { data: hijack } = await outsider.client
      .from("stores")
      .update({ name: "hijacked" })
      .eq("id", store?.id ?? "")
      .select()

    check(
      "a non-member cannot rename another workspace's store",
      !hijack || hijack.length === 0,
      hijack
    )

    // -----------------------------------------------------------------------
    // A direct insert must not bypass the quota
    // -----------------------------------------------------------------------

    const { error: directInsertError } = await outsider.client
      .from("stores")
      .insert({
        workspace_id: raceWorkspace!.id,
        name: "Sneaky",
        subdomain: `sneaky-${RUN_ID}`,
        created_by: outsider.userId,
      })

    check(
      "a store cannot be inserted directly, bypassing the quota",
      Boolean(directInsertError),
      directInsertError?.message
    )

    // -----------------------------------------------------------------------
    // The domain registry is not tenant-writable
    // -----------------------------------------------------------------------
    // The registry decides which hostname serves which store, and the public
    // resolver believes whatever it says. Before migration 20260914000001 a
    // table-wide grant let a workspace ADMIN insert an ACTIVE custom domain
    // they had never proved they owned.
    const { error: domainInsertError } = await owner.client
      .from("domains")
      .insert({
        workspace_id: owner.workspaceId,
        store_id: store?.id ?? "",
        hostname: `claimed-${RUN_ID}.example.com`,
        type: "CUSTOM",
        status: "ACTIVE",
        is_canonical: false,
      })

    check(
      "a tenant cannot add a custom domain directly",
      Boolean(domainInsertError),
      domainInsertError?.message
    )

    const { data: activatedDomain, error: domainUpdateError } = await owner.client
      .from("domains")
      .update({ status: "ACTIVE" })
      .eq("store_id", store?.id ?? "")
      .select()

    check(
      "a tenant cannot activate a domain by updating one",
      Boolean(domainUpdateError) || (activatedDomain ?? []).length === 0,
      { error: domainUpdateError?.message, rows: activatedDomain?.length }
    )

    // -----------------------------------------------------------------------
    // Platform-controlled workspace fields are not tenant-writable
    // -----------------------------------------------------------------------
    // `status` is the operator suspension switch and `slug` is the routing key.
    const { data: rewrittenWorkspace, error: workspaceUpdateError } =
      await owner.client
        .from("workspaces")
        .update({ status: "ACTIVE", slug: `taken-${RUN_ID}` })
        .eq("id", owner.workspaceId)
        .select()

    check(
      "a tenant cannot rewrite its own workspace status or slug",
      Boolean(workspaceUpdateError) ||
        (rewrittenWorkspace ?? []).length === 0,
      {
        error: workspaceUpdateError?.message,
        rows: rewrittenWorkspace?.length,
      }
    )

    // -----------------------------------------------------------------------
    // Deleting a store returns its slot
    // -----------------------------------------------------------------------
    // `stores.max` is a gauge metered as a counter. `used` only ever increased
    // before the trigger in 20260914000002, so a workspace that deleted its
    // only store could never create another one.
    const { data: slotWorkspace, error: slotWorkspaceError } =
      await outsider.client.rpc("create_workspace", {
        workspace_name: `Slot Workspace ${RUN_ID}`,
        workspace_slug: `slot-${RUN_ID}`,
      })

    check(
      "a workspace for the slot check was created",
      !slotWorkspaceError && Boolean(slotWorkspace),
      slotWorkspaceError?.message
    )

    const firstStore = await createStore(
      outsider,
      `slot-one-${RUN_ID}`,
      "Slot One",
      slotWorkspace?.id
    )

    check(
      "the first store uses the only slot",
      !firstStore.error,
      firstStore.error?.message
    )

    const refusedStore = await createStore(
      outsider,
      `slot-two-${RUN_ID}`,
      "Slot Two",
      slotWorkspace?.id
    )

    check(
      "a second store is refused on a one-store plan",
      Boolean(refusedStore.error),
      refusedStore.error?.message
    )

    const { error: deleteStoreError } = await outsider.client
      .from("stores")
      .delete()
      .eq("id", firstStore.data?.id ?? "")

    check("the store can be deleted", !deleteStoreError, deleteStoreError?.message)

    const replacementStore = await createStore(
      outsider,
      `slot-three-${RUN_ID}`,
      "Slot Three",
      slotWorkspace?.id
    )

    check(
      "deleting a store returns its slot",
      !replacementStore.error,
      replacementStore.error?.message
    )
  } finally {
    for (const fixture of [owner, staff, outsider]) {
      if (fixture) {
        // Stores cascade from the workspace.
        const { data: workspaces } = await admin
          .from("workspaces")
          .select("id")
          .eq("created_by", fixture.userId)

        for (const workspace of workspaces ?? []) {
          await admin.from("workspaces").delete().eq("id", workspace.id)
        }

        await admin.auth.admin.deleteUser(fixture.userId)
      }
    }
  }

  console.log()
  finish("store")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
