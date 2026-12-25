/**
 * Row Level Security isolation — Neon/PGlite port of tests/isolation/rls-isolation.ts.
 *
 * Supabase auth sessions/JWTs are replaced by the runtime GUC claims
 * (app.actor / app.user_id / app.workspace_id) in a non-owner app_runtime
 * transaction; the assertions stay the same: one tenant cannot read or write
 * another tenant's rows even with exact ids.
 */
import {
  attempt,
  createChecker,
  createWorkspaceFor,
  seedUser,
  withIsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

withIsolationDb(async (db) => {
  const alice = await seedUser(db, {
    id: "11111111-1111-4111-8111-111111111111",
    email: "isolation-alice@example.com",
    fullName: "Alice Tester",
  })
  const bob = await seedUser(db, {
    id: "22222222-2222-4222-8222-222222222222",
    email: "isolation-bob@example.com",
    fullName: "Bob Tester",
  })

  const aliceWorkspace = await createWorkspaceFor(db, {
    userId: alice.id,
    name: "Alice Workspace",
    slug: "alice-workspace",
  })
  const bobWorkspace = await createWorkspaceFor(db, {
    userId: bob.id,
    name: "Bob Workspace",
    slug: "bob-workspace",
  })

  const aliceWorkspaces = await db.user(alice.id, undefined, async (client) => {
    const result = await client.query(
      "select id::text as id from public.workspaces"
    )
    return result.rows as { id: string }[]
  })

  check(
    "alice sees exactly one workspace",
    aliceWorkspaces.length === 1,
    aliceWorkspaces
  )

  check(
    "alice's list contains her own workspace",
    aliceWorkspaces[0]?.id === aliceWorkspace.id,
    aliceWorkspaces
  )

  const stolenWorkspace = await db.user(
    alice.id,
    aliceWorkspace.id,
    async (client) => {
      const result = await client.query(
        "select id, name from public.workspaces where id = $1",
        [bobWorkspace.id]
      )
      return result.rows
    }
  )

  check(
    "alice cannot read bob's workspace by id",
    stolenWorkspace.length === 0,
    stolenWorkspace
  )

  const bobMemberships = await db.user(
    alice.id,
    aliceWorkspace.id,
    async (client) => {
      const result = await client.query(
        "select id from public.workspace_memberships where workspace_id = $1",
        [bobWorkspace.id]
      )
      return result.rows
    }
  )

  check(
    "alice cannot read bob's memberships",
    bobMemberships.length === 0,
    bobMemberships
  )

  const injected = await attempt(() =>
    db.user(alice.id, aliceWorkspace.id, async (client) => {
      await client.query(
        `insert into public.workspace_memberships (workspace_id, user_id, role)
         values ($1, $2, 'STAFF')`,
        [bobWorkspace.id, alice.id]
      )
    })
  )
  const injectedRowCount = Number(
    await db.scalar<number>(
      "select count(*)::int from public.workspace_memberships where workspace_id = $1 and user_id = $2",
      [bobWorkspace.id, alice.id]
    )
  )

  check(
    "alice cannot grant herself membership of bob's workspace",
    !injected.ok && injectedRowCount === 0,
    { injected, injectedRowCount }
  )

  const renamed = await db.user(
    alice.id,
    aliceWorkspace.id,
    async (client) => {
      const result = await client.query(
        "update public.workspaces set name = 'hijacked' where id = $1",
        [bobWorkspace.id]
      )
      return result.rowCount
    }
  )
  const bobName = await db.scalar<string>(
    "select name from public.workspaces where id = $1",
    [bobWorkspace.id]
  )

  check(
    "alice cannot rename bob's workspace",
    renamed === 0 && bobName === "Bob Workspace",
    { renamed, bobName }
  )

  const bobProfile = await db.user(alice.id, aliceWorkspace.id, async (client) => {
    const result = await client.query(
      "select id, email from public.profiles where id = $1",
      [bob.id]
    )
    return result.rows
  })

  check(
    "alice cannot read bob's profile",
    bobProfile.length === 0,
    bobProfile
  )

  const ownWorkspace = await db.user(bob.id, bobWorkspace.id, async (client) => {
    const result = await client.query(
      "select id, name from public.workspaces where id = $1",
      [bobWorkspace.id]
    )
    return result.rows
  })

  check(
    "bob can read his own workspace",
    ownWorkspace.length === 1,
    ownWorkspace
  )

  const ownMembership = await db.user(bob.id, bobWorkspace.id, async (client) => {
    const result = await client.query(
      `select role::text as role, status::text as status
       from public.workspace_memberships
       where workspace_id = $1`,
      [bobWorkspace.id]
    )
    return result.rows as { role: string; status: string }[]
  })

  check(
    "bob's create_workspace produced an OWNER membership",
    ownMembership[0]?.role === "OWNER" && ownMembership[0]?.status === "ACTIVE",
    ownMembership
  )

  const anonWorkspaces = await db.publicActor(async (client) => {
    const result = await client.query("select id from public.workspaces")
    return result.rows
  })

  check(
    "anonymous client reads no workspaces",
    anonWorkspaces.length === 0,
    anonWorkspaces
  )

  finish("rls-isolation")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
