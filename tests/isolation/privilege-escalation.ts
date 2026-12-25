/**
 * Privilege-escalation test.
 *
 * The isolation test proves tenants cannot see each other. This proves a user
 * cannot escalate their own privileges *inside* their tenant:
 *
 *   - reactivating a suspended profile
 *   - rewriting the email on their profile (diverging from auth.users)
 *   - promoting themselves to OWNER
 *   - removing themselves from a workspace to escape auditing
 *
 *   pnpm legacy:privileges
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "privilege-test-password-1234"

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
  const email = `privilege-${name}-${RUN_ID}@example.com`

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
    { workspace_name: `${name} Workspace`, workspace_slug: `${name}-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  return { userId: created.user.id, email, client, workspaceId: workspace.id }
}

async function main() {
  console.log(`Privilege escalation test (${config.target})\n`)

  let owner: Fixture | undefined
  let adminMember: Fixture | undefined
  let staff: Fixture | undefined

  try {
    owner = await createFixture("owner")
    adminMember = await createFixture("admin")
    staff = await createFixture("staff")

    // Put the other two in the owner's workspace via the service role, so the
    // test starts from legitimate lower-privilege memberships.
    const { error: addError } = await admin
      .from("workspace_memberships")
      .insert([
        {
          workspace_id: owner.workspaceId,
          user_id: adminMember.userId,
          role: "ADMIN",
          status: "ACTIVE",
        },
        {
          workspace_id: owner.workspaceId,
          user_id: staff.userId,
          role: "STAFF",
          status: "ACTIVE",
        },
      ])

    if (addError) {
      throw new Error(`could not add members: ${addError.message}`)
    }

    // 1. A user must not be able to reactivate their own suspended profile.
    const { error: suspendError } = await admin
      .from("profiles")
      .update({ status: "SUSPENDED" })
      .eq("id", owner.userId)

    if (suspendError) {
      throw new Error(`could not suspend profile: ${suspendError.message}`)
    }

    await owner.client
      .from("profiles")
      .update({ status: "ACTIVE" })
      .eq("id", owner.userId)

    const { data: afterStatus } = await admin
      .from("profiles")
      .select("status")
      .eq("id", owner.userId)
      .single()

    check(
      "user cannot reactivate their own suspended profile",
      afterStatus?.status === "SUSPENDED",
      afterStatus
    )

    // Suspension is enforced, not merely recorded: a suspended account has no
    // workspace access at all. Asserted here because this is the only suite that
    // holds an account suspended, and then put back — the rest of the checks
    // below are about privilege escalation, not about containment.
    const {
      data: membershipsWhileSuspended,
      error: membershipsWhileSuspendedError,
    } = await owner.client.from("workspace_memberships").select("workspace_id")

    // No error as well as no rows: a query that failed with 42501 also returns
    // no rows, and must not be allowed to pass as proof of containment.
    check(
      "a suspended account loses its workspace access",
      !membershipsWhileSuspendedError &&
        (membershipsWhileSuspended ?? []).length === 0,
      { error: membershipsWhileSuspendedError?.message, membershipsWhileSuspended }
    )

    await admin
      .from("profiles")
      .update({ status: "ACTIVE", suspended_at: null, suspended_reason: null })
      .eq("id", owner.userId)

    // 2. Changing a profile's email would desynchronise it from auth.users,
    //    which is the authoritative identity record.
    await owner.client
      .from("profiles")
      .update({ email: "attacker@example.com" })
      .eq("id", owner.userId)

    const { data: afterEmail } = await admin
      .from("profiles")
      .select("email")
      .eq("id", owner.userId)
      .single()

    check(
      "user cannot rewrite the email on their own profile",
      afterEmail?.email === owner.email,
      afterEmail
    )

    // 3. STAFF must not be able to promote themselves to OWNER.
    await staff.client
      .from("workspace_memberships")
      .update({ role: "OWNER" })
      .eq("workspace_id", owner.workspaceId)
      .eq("user_id", staff.userId)

    const { data: afterPromotion } = await admin
      .from("workspace_memberships")
      .select("role")
      .eq("workspace_id", owner.workspaceId)
      .eq("user_id", staff.userId)
      .single()

    check(
      "STAFF cannot promote themselves to OWNER",
      afterPromotion?.role === "STAFF",
      afterPromotion
    )

    // 4. STAFF must not be able to remove their own membership to escape review.
    await staff.client
      .from("workspace_memberships")
      .delete()
      .eq("workspace_id", owner.workspaceId)
      .eq("user_id", staff.userId)

    const { data: afterDelete } = await admin
      .from("workspace_memberships")
      .select("id")
      .eq("workspace_id", owner.workspaceId)
      .eq("user_id", staff.userId)

    check(
      "STAFF cannot delete their own membership",
      afterDelete?.length === 1,
      afterDelete
    )

    // 5. Only an OWNER may create an OWNER invitation.
    const { error: inviteOwnerError } = await adminMember.client
      .from("workspace_invitations")
      .insert({
        workspace_id: owner.workspaceId,
        email: `sneaky-${RUN_ID}@example.com`,
        role: "OWNER",
        token_hash: `hash-owner-${RUN_ID}`,
        invited_by: adminMember.userId,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })

    check("ADMIN cannot invite somebody as OWNER", Boolean(inviteOwnerError))

    // 6. The same guard must hold on UPDATE, not just INSERT. Otherwise an
    //    ADMIN could create an ordinary invitation and then promote it to
    //    OWNER before accepting it - accept_invitation() is SECURITY DEFINER
    //    and grants whatever role the row holds.
    const { error: createInviteError } = await adminMember.client
      .from("workspace_invitations")
      .insert({
        workspace_id: owner.workspaceId,
        email: `promote-me-${RUN_ID}@example.com`,
        role: "STAFF",
        token_hash: `hash-promote-${RUN_ID}`,
        invited_by: adminMember.userId,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })

    if (createInviteError) {
      throw new Error(
        `ADMIN could not create a STAFF invitation: ${createInviteError.message}`
      )
    }

    const { error: promoteInviteError } = await adminMember.client
      .from("workspace_invitations")
      .update({ role: "OWNER" })
      .eq("token_hash", `hash-promote-${RUN_ID}`)

    const { data: invitationAfterPromote } = await admin
      .from("workspace_invitations")
      .select("role")
      .eq("token_hash", `hash-promote-${RUN_ID}`)
      .single()

    check(
      "ADMIN cannot escalate an existing invitation to OWNER",
      Boolean(promoteInviteError) && invitationAfterPromote?.role === "STAFF",
      {
        promoteInviteError: promoteInviteError?.message,
        invitationAfterPromote,
      }
    )

    // 7. A workspace must never be left without an owner.
    const { error: orphanError } = await owner.client
      .from("workspace_memberships")
      .delete()
      .eq("workspace_id", owner.workspaceId)
      .eq("user_id", owner.userId)

    const { data: ownersLeft } = await admin
      .from("workspace_memberships")
      .select("role")
      .eq("workspace_id", owner.workspaceId)
      .eq("role", "OWNER")

    check(
      "the last owner cannot remove themselves",
      Boolean(orphanError) && ownersLeft?.length === 1,
      { orphanError: orphanError?.message, ownersLeft }
    )

    // 8. Direct workspace inserts would let a user squat a slug on a workspace
    //    they are not a member of, so creation is limited to create_workspace().
    const { error: squatError } = await staff.client.from("workspaces").insert({
      name: "Squatted",
      slug: `squatted-${RUN_ID}`,
      created_by: staff.userId,
    })

    check("a user cannot insert a workspace directly", Boolean(squatError))

    // 9. A legitimate self-service profile edit must still work, so the
    //    assertions above are not passing merely because every write is denied.
    const { error: renameError } = await owner.client
      .from("profiles")
      .update({ full_name: "Renamed Owner" })
      .eq("id", owner.userId)

    const { data: afterRename } = await admin
      .from("profiles")
      .select("full_name")
      .eq("id", owner.userId)
      .single()

    check(
      "user can still edit their own full name",
      !renameError && afterRename?.full_name === "Renamed Owner",
      { renameError: renameError?.message, afterRename }
    )

    // 10. Accepting an invitation must never lower an existing role. The
    //     membership used to be overwritten with the invited role, so an OWNER
    //     who accepted a STAFF invitation (or had one re-issued at them) was
    //     silently demoted and could lose control of their own workspace.
    const { error: downgradeInviteError } = await adminMember.client
      .from("workspace_invitations")
      .insert({
        workspace_id: owner.workspaceId,
        email: owner.email,
        role: "STAFF",
        token_hash: `hash-downgrade-${RUN_ID}`,
        invited_by: adminMember.userId,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })

    check(
      "a STAFF invitation for an existing owner can be created",
      !downgradeInviteError,
      downgradeInviteError?.message
    )

    const { error: acceptDowngradeError } = await owner.client.rpc(
      "accept_invitation",
      { invitation_token_hash: `hash-downgrade-${RUN_ID}` }
    )

    const { data: ownerAfterAccept } = await admin
      .from("workspace_memberships")
      .select("role")
      .eq("workspace_id", owner.workspaceId)
      .eq("user_id", owner.userId)
      .single()

    check(
      "accepting a STAFF invitation does not demote an OWNER",
      !acceptDowngradeError && ownerAfterAccept?.role === "OWNER",
      {
        error: acceptDowngradeError?.message,
        role: ownerAfterAccept?.role,
      }
    )
  } finally {
    for (const fixture of [owner, adminMember, staff]) {
      if (fixture) {
        await admin.from("workspaces").delete().eq("id", fixture.workspaceId)
        await admin.auth.admin.deleteUser(fixture.userId)
      }
    }
  }

  console.log()
  finish("privilege")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
