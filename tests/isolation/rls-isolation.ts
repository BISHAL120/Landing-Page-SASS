/**
 * Row Level Security isolation test.
 *
 * Proves the claim the whole tenancy model rests on: a signed-in user cannot
 * read or write another workspace's rows, even when they supply its exact ids.
 *
 * Runs against the local Supabase stack using real user sessions, so it
 * exercises the same RLS policies the application hits - not a simulation.
 *
 *   pnpm legacy:isolation
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "isolation-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  email: string
  client: SupabaseClient
  workspaceId: string
}

async function createFixture(name: string): Promise<Fixture> {
  const email = `isolation-${name}-${RUN_ID}@example.com`

  const { data: created, error: createError } =
    await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { full_name: `${name} Tester` },
    })

  if (createError || !created.user) {
    throw new Error(`could not create ${name}: ${createError?.message}`)
  }

  // Separate client per user so each request carries that user's own JWT.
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

  // Exercises the SECURITY DEFINER bootstrap path: this user is not a member of
  // anything yet, so RLS alone could not admit them.
  const { data: workspace, error: workspaceError } = await client.rpc(
    "create_workspace",
    { workspace_name: `${name} Workspace`, workspace_slug: `${name}-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(
      `could not create workspace for ${name}: ${workspaceError?.message}`
    )
  }

  return { userId: created.user.id, email, client, workspaceId: workspace.id }
}

async function cleanup(fixtures: Fixture[]) {
  for (const fixture of fixtures) {
    // workspaces.created_by is ON DELETE RESTRICT, so the workspace has to go
    // first or the user deletion fails.
    await admin.from("workspaces").delete().eq("id", fixture.workspaceId)
    await admin.auth.admin.deleteUser(fixture.userId)
  }
}

async function main() {
  console.log(`RLS isolation test (${config.target})\n`)

  let alice: Fixture | undefined
  let bob: Fixture | undefined

  try {
    alice = await createFixture("alice")
    bob = await createFixture("bob")

    console.log(`  alice workspace: ${alice.workspaceId}`)
    console.log(`  bob   workspace: ${bob.workspaceId}\n`)

    // 1. Listing returns only your own workspaces.
    const { data: aliceWorkspaces } = await alice.client
      .from("workspaces")
      .select("id")

    check(
      "alice sees exactly one workspace",
      aliceWorkspaces?.length === 1,
      aliceWorkspaces
    )

    check(
      "alice's list contains her own workspace",
      aliceWorkspaces?.[0]?.id === alice.workspaceId,
      aliceWorkspaces
    )

    // 2. Fetching another tenant's row by its exact id yields nothing.
    const { data: stolenWorkspace } = await alice.client
      .from("workspaces")
      .select("id, name")
      .eq("id", bob.workspaceId)

    check(
      "alice cannot read bob's workspace by id",
      stolenWorkspace?.length === 0,
      stolenWorkspace
    )

    // 3. The membership table is not a way around the workspace policy.
    const { data: bobMemberships } = await alice.client
      .from("workspace_memberships")
      .select("id")
      .eq("workspace_id", bob.workspaceId)

    check(
      "alice cannot read bob's memberships",
      bobMemberships?.length === 0,
      bobMemberships
    )

    // 4. Writes across the tenant boundary are refused.
    const { data: injected } = await alice.client
      .from("workspace_memberships")
      .insert({ workspace_id: bob.workspaceId, user_id: alice.userId })
      .select()

    check(
      "alice cannot grant herself membership of bob's workspace",
      !injected || injected.length === 0,
      injected
    )

    const { data: renamed } = await alice.client
      .from("workspaces")
      .update({ name: "hijacked" })
      .eq("id", bob.workspaceId)
      .select()

    check(
      "alice cannot rename bob's workspace",
      !renamed || renamed.length === 0,
      renamed
    )

    // 5. A profile is private to its owner.
    const { data: bobProfile } = await alice.client
      .from("profiles")
      .select("id, email")
      .eq("id", bob.userId)

    check(
      "alice cannot read bob's profile",
      bobProfile?.length === 0,
      bobProfile
    )

    // 6. The positive case: the owner can still read their own data, so the
    //    assertions above are not passing merely because everything is denied.
    const { data: ownWorkspace } = await bob.client
      .from("workspaces")
      .select("id, name")
      .eq("id", bob.workspaceId)

    check(
      "bob can read his own workspace",
      ownWorkspace?.length === 1,
      ownWorkspace
    )

    const { data: ownMembership } = await bob.client
      .from("workspace_memberships")
      .select("role, status")
      .eq("workspace_id", bob.workspaceId)

    check(
      "bob's create_workspace produced an OWNER membership",
      ownMembership?.[0]?.role === "OWNER" &&
        ownMembership?.[0]?.status === "ACTIVE",
      ownMembership
    )

    // 7. An unauthenticated client sees nothing at all.
    const anon = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const { data: anonWorkspaces } = await anon.from("workspaces").select("id")

    check(
      "anonymous client reads no workspaces",
      !anonWorkspaces || anonWorkspaces.length === 0,
      anonWorkspaces
    )
  } finally {
    await cleanup(
      [alice, bob].filter((fixture): fixture is Fixture => !!fixture)
    )
  }

  finish("isolation")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
