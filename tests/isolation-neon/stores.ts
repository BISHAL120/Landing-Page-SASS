/**
 * Store creation — Neon/PGlite port of tests/isolation/stores.ts.
 *
 * Preserves the store limit, global subdomain uniqueness, role enforcement,
 * direct-write refusals, domain registry protection and slot release on delete.
 */
import { PLATFORM_DOMAIN } from "../../lib/stores/schema.ts"
import {
  addMembership,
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
  id: string
  email: string
  workspaceId: string
}

async function createFixture(
  db: IsolationDb,
  name: string
): Promise<Fixture> {
  const user = await seedUser(db, {
    email: `store-${name}@example.com`,
    fullName: `${name} Tester`,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Workspace`,
    slug: `${name}-store-workspace`,
  })

  return { id: user.id, email: user.email, workspaceId: workspace.id }
}

async function usageOf(
  db: IsolationDb,
  userId: string,
  workspaceId: string
) {
  return db.user(userId, workspaceId, async (client) => {
    const result = await client.query(
      "select * from public.get_usage($1, 'stores.max')",
      [workspaceId]
    )
    return result.rows[0] as {
      used: number
      reserved: number
      hard_limit: number
    }
  })
}

withIsolationDb(async (db) => {
  const owner = await createFixture(db, "owner")
  const staff = await createFixture(db, "staff")
  const outsider = await createFixture(db, "outsider")
  const slotOwner = await createFixture(db, "slot")

  // -------------------------------------------------------------------------
  // Creation
  // -------------------------------------------------------------------------

  const store = await createStoreFor(db, {
    userId: owner.id,
    workspaceId: owner.workspaceId,
    name: "Main Store",
    subdomain: "main-shop",
  })

  check("a workspace can create a store", Boolean(store.id))
  check("the store starts as a DRAFT", store.status === "DRAFT", store.status)

  const settings = await db.one<{ store_id: string }>(
    "select store_id::text as store_id from public.store_settings where store_id = $1",
    [store.id]
  )
  check(
    "creation also writes the store's settings row",
    settings?.store_id === store.id,
    settings
  )

  const domains = await db.query<{
    hostname: string
    type: string
    status: string
    is_canonical: boolean
  }>(
    `select hostname, type::text as type, status::text as status, is_canonical
     from public.domains where store_id = $1`,
    [store.id]
  )
  check(
    "creation also maps the platform subdomain as canonical",
    domains.length === 1 &&
      domains[0]?.hostname === `main-shop.${PLATFORM_DOMAIN}` &&
      domains[0]?.type === "SUBDOMAIN" &&
      domains[0]?.status === "ACTIVE" &&
      domains[0]?.is_canonical === true,
    domains
  )

  const usage = await usageOf(db, owner.id, owner.workspaceId)
  check(
    "creating a store consumes exactly one slot",
    Number(usage.used) === 1 && Number(usage.reserved) === 0,
    usage
  )

  // -------------------------------------------------------------------------
  // Plan limit (Free allows one store)
  // -------------------------------------------------------------------------

  const second = await expectCode(
    () =>
      createStoreFor(db, {
        userId: owner.id,
        workspaceId: owner.workspaceId,
        name: "Second Store",
        subdomain: "second-shop",
      }),
    "P0003"
  )
  check("the second store is refused on the Free plan", second.ok, second.error)

  const afterRefusal = await usageOf(db, owner.id, owner.workspaceId)
  check(
    "the refusal does not leak or burn a slot",
    Number(afterRefusal.used) === 1 && Number(afterRefusal.reserved) === 0,
    afterRefusal
  )

  const storesInWorkspace = await db.user(
    owner.id,
    owner.workspaceId,
    async (client) => {
      const result = await client.query(
        "select id::text as id from public.stores where workspace_id = $1",
        [owner.workspaceId]
      )
      return result.rows
    }
  )
  check(
    "the refused store was not created",
    storesInWorkspace.length === 1,
    storesInWorkspace
  )

  // -------------------------------------------------------------------------
  // Subdomain uniqueness is global, not per workspace
  // -------------------------------------------------------------------------

  const collision = await expectCode(
    () =>
      createStoreFor(db, {
        userId: outsider.id,
        workspaceId: outsider.workspaceId,
        name: "Impostor",
        subdomain: "main-shop",
      }),
    "23505"
  )
  check(
    "a subdomain taken in another workspace is refused",
    collision.ok,
    collision.error
  )

  const outsiderUsage = await usageOf(db, outsider.id, outsider.workspaceId)
  check(
    "a refused collision does not consume the other workspace's slot",
    Number(outsiderUsage.used) === 0,
    outsiderUsage
  )

  const availability = await db.user(
    outsider.id,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select public.store_subdomain_available($1) as taken, public.store_subdomain_available($2) as free",
        ["main-shop", "free-shop"]
      )
      return result.rows[0] as { taken: boolean; free: boolean }
    }
  )
  check(
    "subdomain availability reports taken and free correctly",
    availability.taken === false && availability.free === true,
    availability
  )

  // -------------------------------------------------------------------------
  // Authorization
  // -------------------------------------------------------------------------

  await addMembership(db, {
    workspaceId: owner.workspaceId,
    userId: staff.id,
    role: "STAFF",
  })

  const staffStore = await expectCode(
    () =>
      createStoreFor(db, {
        userId: staff.id,
        workspaceId: owner.workspaceId,
        name: "Staff Store",
        subdomain: "staff-shop",
      }),
    "42501"
  )
  check("STAFF cannot create a store", staffStore.ok, staffStore.error)

  const outsiderStore = await expectCode(
    () =>
      createStoreFor(db, {
        userId: outsider.id,
        workspaceId: owner.workspaceId,
        name: "Outsider Store",
        subdomain: "outsider-shop",
      }),
    "42501"
  )
  check(
    "a non-member cannot create a store in someone else's workspace",
    outsiderStore.ok,
    outsiderStore.error
  )

  const afterRefusals = await usageOf(db, owner.id, owner.workspaceId)
  check(
    "refused stores consumed no slots in the target workspace",
    Number(afterRefusals.used) === 1,
    afterRefusals
  )

  // -------------------------------------------------------------------------
  // Invalid input
  // -------------------------------------------------------------------------

  const badSubdomain = await expectCode(
    () =>
      createStoreFor(db, {
        userId: owner.id,
        workspaceId: owner.workspaceId,
        name: "Bad",
        subdomain: "Bad_Subdomain!",
      }),
    "22023"
  )
  check("an invalid subdomain is rejected", badSubdomain.ok, badSubdomain.error)

  // -------------------------------------------------------------------------
  // Last slot cannot be handed out twice (PGlite serialises one connection;
  // the invariant is exercised sequentially against the same limit/lock path)
  // -------------------------------------------------------------------------

  const raceA = await attempt(() =>
    createStoreFor(db, {
      userId: outsider.id,
      workspaceId: outsider.workspaceId,
      name: "Race a",
      subdomain: "race-a-shop",
    })
  )
  const raceB = await attempt(() =>
    createStoreFor(db, {
      userId: outsider.id,
      workspaceId: outsider.workspaceId,
      name: "Race b",
      subdomain: "race-b-shop",
    })
  )
  const winners = [raceA, raceB].filter((result) => result.ok)

  check(
    "last-slot contention cannot exceed the limit",
    winners.length === 1,
    {
      winners: winners.length,
      errors: [raceA, raceB].map((result) =>
        result.ok ? null : result.code
      ),
    }
  )

  const raceUsage = await usageOf(db, outsider.id, outsider.workspaceId)
  check(
    "the contended workspace is left with exactly one consumed slot",
    Number(raceUsage.used) === 1 && Number(raceUsage.reserved) === 0,
    raceUsage
  )

  // -------------------------------------------------------------------------
  // Tenant isolation on the new tables
  // -------------------------------------------------------------------------

  const stolenStore = await db.user(
    outsider.id,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select id, name from public.stores where id = $1",
        [store.id]
      )
      return result.rows
    }
  )
  check(
    "a non-member cannot read another workspace's store",
    stolenStore.length === 0,
    stolenStore
  )

  const stolenDomain = await db.user(
    outsider.id,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "select hostname from public.domains where store_id = $1",
        [store.id]
      )
      return result.rows
    }
  )
  check(
    "a non-member cannot read another workspace's domains",
    stolenDomain.length === 0,
    stolenDomain
  )

  const hijack = await db.user(
    outsider.id,
    outsider.workspaceId,
    async (client) => {
      const result = await client.query(
        "update public.stores set name = 'hijacked' where id = $1",
        [store.id]
      )
      return result.rowCount
    }
  )
  check(
    "a non-member cannot rename another workspace's store",
    hijack === 0,
    hijack
  )

  // -------------------------------------------------------------------------
  // A direct insert must not bypass the quota
  // -------------------------------------------------------------------------

  const directInsert = await attempt(() =>
    db.user(outsider.id, outsider.workspaceId, async (client) => {
      await client.query(
        `insert into public.stores
           (workspace_id, name, subdomain, created_by)
         values ($1, 'Sneaky', 'sneaky-shop', $2)`,
        [outsider.workspaceId, outsider.id]
      )
    })
  )
  check(
    "a store cannot be inserted directly, bypassing the quota",
    !directInsert.ok,
    directInsert.ok ? "insert succeeded" : directInsert.code
  )

  // -------------------------------------------------------------------------
  // The domain registry is not tenant-writable
  // -------------------------------------------------------------------------

  const domainInsert = await attempt(() =>
    db.user(owner.id, owner.workspaceId, async (client) => {
      await client.query(
        `insert into public.domains
           (workspace_id, store_id, hostname, type, status, is_canonical)
         values ($1, $2, 'claimed.example.com', 'CUSTOM', 'ACTIVE', false)`,
        [owner.workspaceId, store.id]
      )
    })
  )
  check(
    "a tenant cannot add a custom domain directly",
    !domainInsert.ok,
    domainInsert.ok ? "insert succeeded" : domainInsert.code
  )

  const domainUpdate = await attempt(() =>
    db.user(owner.id, owner.workspaceId, async (client) => {
      const result = await client.query(
        "update public.domains set status = 'ACTIVE' where store_id = $1",
        [store.id]
      )
      return result.rowCount
    })
  )
  check(
    "a tenant cannot activate a domain by updating one",
    !domainUpdate.ok || domainUpdate.value === 0,
    domainUpdate
  )

  // -------------------------------------------------------------------------
  // Platform-controlled workspace fields are not tenant-writable
  // -------------------------------------------------------------------------

  const workspaceUpdate = await attempt(() =>
    db.user(owner.id, owner.workspaceId, async (client) => {
      const result = await client.query(
        "update public.workspaces set status = 'ACTIVE', slug = $1 where id = $2",
        ["taken-slug", owner.workspaceId]
      )
      return result.rowCount
    })
  )
  const workspaceAfter = await db.one<{ slug: string; status: string }>(
    "select slug, status::text as status from public.workspaces where id = $1",
    [owner.workspaceId]
  )
  check(
    "a tenant cannot rewrite its own workspace status or slug",
    workspaceAfter?.slug === "owner-store-workspace" &&
      workspaceAfter.status === "ACTIVE" &&
      (!workspaceUpdate.ok || workspaceUpdate.value === 0),
    { workspaceUpdate, workspaceAfter }
  )

  // -------------------------------------------------------------------------
  // Deleting a store returns its slot
  // -------------------------------------------------------------------------

  const firstStore = await attempt(() =>
    createStoreFor(db, {
      userId: slotOwner.id,
      workspaceId: slotOwner.workspaceId,
      name: "Slot One",
      subdomain: "slot-one",
    })
  )
  check("the first store uses the only slot", firstStore.ok, firstStore)

  const refusedSlot = await expectCode(
    () =>
      createStoreFor(db, {
        userId: slotOwner.id,
        workspaceId: slotOwner.workspaceId,
        name: "Slot Two",
        subdomain: "slot-two",
      }),
    "P0003"
  )
  check(
    "a second store is refused on a one-store plan",
    refusedSlot.ok,
    refusedSlot.error
  )

  const deleteStore = await attempt(() =>
    db.user(slotOwner.id, slotOwner.workspaceId, async (client) => {
      if (firstStore.ok) {
        await client.query("delete from public.stores where id = $1", [
          firstStore.value.id,
        ])
      }
    })
  )
  check("the store can be deleted", deleteStore.ok, deleteStore)

  const replacement = await attempt(() =>
    createStoreFor(db, {
      userId: slotOwner.id,
      workspaceId: slotOwner.workspaceId,
      name: "Slot Three",
      subdomain: "slot-three",
    })
  )
  check("deleting a store returns its slot", replacement.ok, replacement)

  finish("stores")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
