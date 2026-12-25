/**
 * Privilege escalation — Neon/PGlite port of tests/isolation/privilege-escalation.ts.
 *
 * Mirrors the original: a user cannot escalate inside their own tenant —
 * reactivating a suspended profile, rewriting email, self-promoting, escaping
 * membership rules, or promoting an invitation to OWNER.
 */
import {
  addMembership,
  attempt,
  createChecker,
  createWorkspaceFor,
  expectCode,
  grantPlatformAdmin,
  seedUser,
  withIsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

function activeProfilePatch() {
  return "status = 'ACTIVE'::public.profile_status, suspended_at = null, suspended_reason = null"
}

withIsolationDb(async (db) => {
  const owner = await seedUser(db, {
    id: "11111111-1111-4111-8111-111111111111",
    email: "privilege-owner@example.com",
    fullName: "Owner Tester",
  })
  const adminMember = await seedUser(db, {
    id: "22222222-2222-4222-8222-222222222222",
    email: "privilege-admin@example.com",
    fullName: "Admin Tester",
  })
  const staff = await seedUser(db, {
    id: "33333333-3333-4333-8333-333333333333",
    email: "privilege-staff@example.com",
    fullName: "Staff Tester",
  })

  const ownerWorkspace = await createWorkspaceFor(db, {
    userId: owner.id,
    name: "Owner Workspace",
    slug: "owner-workspace",
  })

  await addMembership(db, {
    workspaceId: ownerWorkspace.id,
    userId: adminMember.id,
    role: "ADMIN",
  })
  await addMembership(db, {
    workspaceId: ownerWorkspace.id,
    userId: staff.id,
    role: "STAFF",
  })

  // 1. A user must not be able to reactivate their own suspended profile.
  await db.service(async (client) => {
    await client.query(
      `update public.profiles
       set status = 'SUSPENDED'::public.profile_status,
           suspended_at = now(),
           suspended_reason = 'test suspension'
       where id = $1`,
      [owner.id]
    )
  })

  const reactivateAttempt = await attempt(() =>
    db.user(owner.id, ownerWorkspace.id, async (client) => {
      const result = await client.query(
        `update public.profiles set ${activeProfilePatch()} where id = $1`,
        [owner.id]
      )
      return result.rowCount
    })
  )
  const afterStatus = await db.one<{ status: string }>(
    "select status::text as status from public.profiles where id = $1",
    [owner.id]
  )

  check(
    "user cannot reactivate their own suspended profile",
    afterStatus?.status === "SUSPENDED" &&
      (!reactivateAttempt.ok || reactivateAttempt.value === 0),
    { attempt: reactivateAttempt, afterStatus }
  )

  // Suspension is enforced: a suspended account has no workspace access.
  const whileSuspended = await attempt(() =>
    db.user(owner.id, ownerWorkspace.id, async (client) => {
      const result = await client.query(
        "select workspace_id from public.workspace_memberships"
      )
      return result.rows
    })
  )

  check(
    "a suspended account loses its workspace access",
    whileSuspended.ok && whileSuspended.value.length === 0,
    whileSuspended
  )

  await db.service(async (client) => {
    await client.query(
      `update public.profiles set ${activeProfilePatch()} where id = $1`,
      [owner.id]
    )
  })

  // 2. Changing a profile's email would desynchronise it from auth_users.
  const emailAttempt = await attempt(() =>
    db.user(owner.id, ownerWorkspace.id, async (client) => {
      const result = await client.query(
        "update public.profiles set email = $1 where id = $2",
        ["attacker@example.com", owner.id]
      )
      return result.rowCount
    })
  )
  const afterEmail = await db.one<{ email: string }>(
    "select email from public.profiles where id = $1",
    [owner.id]
  )

  check(
    "user cannot rewrite the email on their own profile",
    afterEmail?.email === owner.email &&
      (!emailAttempt.ok || emailAttempt.value === 0),
    { emailAttempt, afterEmail }
  )

  // 3. STAFF must not be able to promote themselves to OWNER.
  const promoteAttempt = await attempt(() =>
    db.user(staff.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `update public.workspace_memberships
         set role = 'OWNER'::public.workspace_role
         where workspace_id = $1 and user_id = $2`,
        [ownerWorkspace.id, staff.id]
      )
    })
  )
  const afterPromotion = await db.one<{ role: string }>(
    `select role::text as role from public.workspace_memberships
     where workspace_id = $1 and user_id = $2`,
    [ownerWorkspace.id, staff.id]
  )

  check(
    "STAFF cannot promote themselves to OWNER",
    promoteAttempt.ok && afterPromotion?.role === "STAFF",
    { promoteAttempt, afterPromotion }
  )

  // 4. STAFF must not be able to delete their own membership.
  const deleteOwnAttempt = await attempt(() =>
    db.user(staff.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `delete from public.workspace_memberships
         where workspace_id = $1 and user_id = $2`,
        [ownerWorkspace.id, staff.id]
      )
    })
  )
  const afterDelete = await db.scalar<number>(
    `select count(*)::int from public.workspace_memberships
     where workspace_id = $1 and user_id = $2`,
    [ownerWorkspace.id, staff.id]
  )

  check(
    "STAFF cannot delete their own membership",
    deleteOwnAttempt.ok && afterDelete === 1,
    { deleteOwnAttempt, afterDelete }
  )

  // 5. Only an OWNER may create an OWNER invitation.
  const inviteOwnerAttempt = await attempt(() =>
    db.user(adminMember.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `insert into public.workspace_invitations
           (workspace_id, email, role, token_hash, invited_by, expires_at)
         values ($1, $2, 'OWNER'::public.workspace_role, $3, $4, now() + interval '1 day')`,
        [ownerWorkspace.id, "sneaky@example.com", "hash-owner-1", adminMember.id]
      )
    })
  )

  check(
    "ADMIN cannot invite somebody as OWNER",
    !inviteOwnerAttempt.ok,
    inviteOwnerAttempt
  )

  // 6. Same guard on UPDATE: ADMIN cannot escalate an existing invitation.
  const createInvite = await attempt(() =>
    db.user(adminMember.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `insert into public.workspace_invitations
           (workspace_id, email, role, token_hash, invited_by, expires_at)
         values ($1, $2, 'STAFF'::public.workspace_role, $3, $4, now() + interval '1 day')`,
        [ownerWorkspace.id, "promote-me@example.com", "hash-promote-1", adminMember.id]
      )
    })
  )
  const promoteInviteAttempt = await attempt(() =>
    db.user(adminMember.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `update public.workspace_invitations
         set role = 'OWNER'::public.workspace_role
         where token_hash = $1`,
        ["hash-promote-1"]
      )
    })
  )
  const invitationAfterPromote = await db.one<{ role: string }>(
    "select role::text as role from public.workspace_invitations where token_hash = $1",
    ["hash-promote-1"]
  )

  check(
    "ADMIN cannot escalate an existing invitation to OWNER",
    createInvite.ok &&
      !promoteInviteAttempt.ok &&
      invitationAfterPromote?.role === "STAFF",
    { createInvite, promoteInviteAttempt, invitationAfterPromote }
  )

  // 7. A workspace must never be left without an owner.
  const orphanAttempt = await attempt(() =>
    db.user(owner.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `delete from public.workspace_memberships
         where workspace_id = $1 and user_id = $2`,
        [ownerWorkspace.id, owner.id]
      )
    })
  )
  const ownersLeft = await db.scalar<number>(
    `select count(*)::int from public.workspace_memberships
     where workspace_id = $1 and role = 'OWNER'::public.workspace_role`,
    [ownerWorkspace.id]
  )

  check(
    "the last owner cannot remove themselves",
    !orphanAttempt.ok && ownersLeft === 1,
    { orphanAttempt, ownersLeft }
  )

  // 8. A user cannot insert a workspace directly.
  const squatAttempt = await attempt(() =>
    db.user(staff.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `insert into public.workspaces (name, slug, created_by)
         values ('Squatted', 'squatted', $1)`,
        [staff.id]
      )
    })
  )

  check(
    "a user cannot insert a workspace directly",
    !squatAttempt.ok,
    squatAttempt
  )

  // 9. A legitimate self-service profile edit must still work.
  const renameAttempt = await attempt(() =>
    db.user(owner.id, ownerWorkspace.id, async (client) => {
      await client.query(
        "update public.profiles set full_name = 'Renamed Owner' where id = $1",
        [owner.id]
      )
    })
  )
  const afterRename = await db.one<{ full_name: string }>(
    "select full_name from public.profiles where id = $1",
    [owner.id]
  )

  check(
    "user can still edit their own full name",
    renameAttempt.ok && afterRename?.full_name === "Renamed Owner",
    { renameAttempt, afterRename }
  )

  // 10. Accepting an invitation must never lower an existing role.
  const downgradeInvite = await attempt(() =>
    db.user(adminMember.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `insert into public.workspace_invitations
           (workspace_id, email, role, token_hash, invited_by, expires_at)
         values ($1, $2, 'STAFF'::public.workspace_role, $3, $4, now() + interval '1 day')`,
        [ownerWorkspace.id, owner.email, "hash-downgrade-1", adminMember.id]
      )
    })
  )

  check(
    "a STAFF invitation for an existing owner can be created",
    downgradeInvite.ok,
    downgradeInvite
  )

  const acceptDowngrade = await attempt(() =>
    db.user(owner.id, ownerWorkspace.id, async (client) => {
      await client.query("select public.accept_invitation($1)", [
        "hash-downgrade-1",
      ])
    })
  )
  const ownerAfterAccept = await db.one<{ role: string }>(
    `select role::text as role from public.workspace_memberships
     where workspace_id = $1 and user_id = $2`,
    [ownerWorkspace.id, owner.id]
  )

  check(
    "accepting a STAFF invitation does not demote an OWNER",
    acceptDowngrade.ok && ownerAfterAccept?.role === "OWNER",
    { acceptDowngrade, ownerAfterAccept }
  )

  // 11. An ADMIN must not promote another member to OWNER either.
  const promoteMemberAttempt = await attempt(() =>
    db.user(adminMember.id, ownerWorkspace.id, async (client) => {
      const result = await client.query(
        `update public.workspace_memberships
         set role = 'OWNER'::public.workspace_role
         where workspace_id = $1 and user_id = $2`,
        [ownerWorkspace.id, staff.id]
      )
      return result.rowCount
    })
  )
  const staffRoleAfterPromote = await db.one<{ role: string }>(
    `select role::text as role from public.workspace_memberships
     where workspace_id = $1 and user_id = $2`,
    [ownerWorkspace.id, staff.id]
  )
  check(
    "ADMIN cannot promote another member to OWNER",
    (!promoteMemberAttempt.ok || promoteMemberAttempt.value === 0) &&
      staffRoleAfterPromote?.role === "STAFF",
    { promoteMemberAttempt, staffRoleAfterPromote }
  )

  // 12. An ADMIN must not demote or suspend an OWNER.
  const demoteOwnerAttempt = await attempt(() =>
    db.user(adminMember.id, ownerWorkspace.id, async (client) => {
      const result = await client.query(
        `update public.workspace_memberships
         set role = 'STAFF'::public.workspace_role,
             status = 'SUSPENDED'::public.membership_status
         where workspace_id = $1 and user_id = $2`,
        [ownerWorkspace.id, owner.id]
      )
      return result.rowCount
    })
  )
  const ownerMembershipAfterDemote = await db.one<{
    role: string
    status: string
  }>(
    `select role::text as role, status::text as status
     from public.workspace_memberships
     where workspace_id = $1 and user_id = $2`,
    [ownerWorkspace.id, owner.id]
  )
  check(
    "ADMIN cannot demote or suspend an OWNER",
    (!demoteOwnerAttempt.ok || demoteOwnerAttempt.value === 0) &&
      ownerMembershipAfterDemote?.role === "OWNER" &&
      ownerMembershipAfterDemote.status === "ACTIVE",
    { demoteOwnerAttempt, ownerMembershipAfterDemote }
  )

  // 13. The last owner must not be able to demote themselves via UPDATE.
  const demoteSelfAttempt = await attempt(() =>
    db.user(owner.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `update public.workspace_memberships
         set role = 'ADMIN'::public.workspace_role
         where workspace_id = $1 and user_id = $2`,
        [ownerWorkspace.id, owner.id]
      )
    })
  )
  const ownerRoleAfterSelfDemote = await db.one<{ role: string }>(
    `select role::text as role from public.workspace_memberships
     where workspace_id = $1 and user_id = $2`,
    [ownerWorkspace.id, owner.id]
  )
  check(
    "the last owner cannot demote themselves",
    !demoteSelfAttempt.ok &&
      demoteSelfAttempt.code === "P0001" &&
      ownerRoleAfterSelfDemote?.role === "OWNER",
    { demoteSelfAttempt, ownerRoleAfterSelfDemote }
  )

  // 14. An invitation issued to one address cannot be accepted by another.
  const createWrongEmailInvite = await attempt(() =>
    db.user(owner.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `insert into public.workspace_invitations
           (workspace_id, email, role, token_hash, invited_by, expires_at)
         values ($1, $2, 'STAFF'::public.workspace_role, $3, $4, now() + interval '1 day')`,
        [
          ownerWorkspace.id,
          "intended-recipient@example.com",
          "hash-wrong-email",
          owner.id,
        ]
      )
    })
  )
  const acceptWrongEmail = await expectCode(
    () =>
      db.user(staff.id, ownerWorkspace.id, async (client) => {
        await client.query("select public.accept_invitation($1)", [
          "hash-wrong-email",
        ])
      }),
    "42501"
  )
  const wrongEmailInvitation = await db.one<{
    accepted_at: Date | string | null
  }>(
    "select accepted_at from public.workspace_invitations where token_hash = $1",
    ["hash-wrong-email"]
  )
  check(
    "an invitation for a different email address cannot be accepted",
    createWrongEmailInvite.ok &&
      acceptWrongEmail.ok &&
      wrongEmailInvitation?.accepted_at === null,
    { createWrongEmailInvite, acceptWrongEmail, wrongEmailInvitation }
  )

  // 15. Expired and already-accepted invitations are refused.
  const createExpiredInvite = await attempt(() =>
    db.user(owner.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `insert into public.workspace_invitations
           (workspace_id, email, role, token_hash, invited_by, expires_at)
         values ($1, $2, 'STAFF'::public.workspace_role, $3, $4, now() - interval '1 hour')`,
        [
          ownerWorkspace.id,
          staff.email,
          "hash-expired-invite",
          owner.id,
        ]
      )
    })
  )
  const acceptExpired = await expectCode(
    () =>
      db.user(staff.id, ownerWorkspace.id, async (client) => {
        await client.query("select public.accept_invitation($1)", [
          "hash-expired-invite",
        ])
      }),
    "P0002"
  )
  const acceptReplay = await expectCode(
    () =>
      db.user(owner.id, ownerWorkspace.id, async (client) => {
        await client.query("select public.accept_invitation($1)", [
          "hash-downgrade-1",
        ])
      }),
    "P0002"
  )
  const expiredInvitation = await db.one<{
    accepted_at: Date | string | null
  }>(
    "select accepted_at from public.workspace_invitations where token_hash = $1",
    ["hash-expired-invite"]
  )
  check(
    "expired and already-accepted invitations cannot be accepted again",
    createExpiredInvite.ok &&
      acceptExpired.ok &&
      acceptReplay.ok &&
      expiredInvitation?.accepted_at === null,
    { createExpiredInvite, acceptExpired, acceptReplay, expiredInvitation }
  )

  // 16. A STAFF member cannot insert a membership directly.
  const platformAdmin = await seedUser(db, {
    email: "privilege-platform-admin@example.com",
    fullName: "Platform Operator",
  })
  await grantPlatformAdmin(
    db,
    platformAdmin.id,
    platformAdmin.email,
    "privilege test"
  )
  const staffInsertMembership = await attempt(() =>
    db.user(staff.id, ownerWorkspace.id, async (client) => {
      await client.query(
        `insert into public.workspace_memberships (workspace_id, user_id, role)
         values ($1, $2, 'ADMIN'::public.workspace_role)`,
        [ownerWorkspace.id, platformAdmin.id]
      )
    })
  )
  const injectedMembership = await db.scalar<number>(
    `select count(*)::int from public.workspace_memberships
     where workspace_id = $1 and user_id = $2`,
    [ownerWorkspace.id, platformAdmin.id]
  )
  check(
    "STAFF cannot insert a membership row directly",
    !staffInsertMembership.ok && injectedMembership === 0,
    { staffInsertMembership, injectedMembership }
  )

  // 17. Platform admin is not a tenant bypass; membership is still required.
  const platformReadsTenant = await db.user(
    platformAdmin.id,
    ownerWorkspace.id,
    async (client) => {
      const stores = await client.query(
        "select id from public.stores where workspace_id = $1",
        [ownerWorkspace.id]
      )
      const products = await client.query(
        "select id from public.products where workspace_id = $1",
        [ownerWorkspace.id]
      )
      const orders = await client.query(
        "select id from public.orders where workspace_id = $1",
        [ownerWorkspace.id]
      )
      return stores.rows.length + products.rows.length + orders.rows.length
    }
  )
  check(
    "a platform admin without workspace membership reads no tenant rows",
    platformReadsTenant === 0,
    platformReadsTenant
  )

  finish("privilege-escalation")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
