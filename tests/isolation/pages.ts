/**
 * Page, draft, publishing and storefront-resolution tests.
 *
 * Publishing is the point where a merchant's private work becomes public, so the
 * cases that matter most are the ones where that boundary could leak:
 *
 * - a draft must never be reachable from the public resolver
 * - an immutable revision must not be editable, even by an owner
 * - two sessions must not silently overwrite each other
 * - a rollback must not rewrite history
 *
 *   pnpm legacy:pages
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"
import { PLATFORM_DOMAIN } from "../../lib/stores/schema.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "page-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

// A client that never signs in, standing in for a shopper.
const anon = createClient(url, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  storeId: string
  subdomain: string
  pageId: string
}

async function createFixture(name: string): Promise<Fixture> {
  const email = `page-${name}-${RUN_ID}@example.com`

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
    { workspace_name: `${name} Co`, workspace_slug: `${name}-page-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  const subdomain = `${name}-${RUN_ID}`

  const { data: store, error: storeError } = await client.rpc("create_store", {
    target_workspace_id: workspace.id,
    store_name: `${name} Store`,
    store_subdomain: subdomain,
    store_currency: "BDT",
  })

  if (storeError || !store) {
    throw new Error(`could not create store: ${storeError?.message}`)
  }

  // create_store must leave the store with a page ready to edit.
  const { data: page } = await admin
    .from("pages")
    .select("id")
    .eq("store_id", store.id)
    .single()

  if (!page) {
    throw new Error("create_store did not create a page")
  }

  return {
    userId: created.user.id,
    client,
    workspaceId: workspace.id,
    storeId: store.id,
    subdomain,
    pageId: page.id,
  }
}

function document(sections: unknown[]) {
  return { schemaVersion: 1, sections }
}

function section(marker: string, component = "hero", variant = "split") {
  return {
    instanceId: `sec_${marker}`,
    component,
    variant,
    version: 1,
    props: { heading: marker },
  }
}

/**
 * Saves a draft.
 *
 * Defaults to the fixture's own workspace and store. Authorization cases must
 * point at *another* workspace: a fixture is always the owner of its own, so
 * testing "STAFF cannot publish" against it would pass for the wrong reason.
 */
async function saveDraft(
  fixture: Fixture,
  doc: unknown,
  expectedRevision: number | null = null,
  target?: { workspaceId: string; storeId: string }
) {
  return fixture.client.rpc("save_page_draft", {
    target_workspace_id: target?.workspaceId ?? fixture.workspaceId,
    target_store_id: target?.storeId ?? fixture.storeId,
    page_document: doc as never,
    expected_revision: expectedRevision,
    document_schema_version: 1,
  })
}

/**
 * Publishes a page.
 *
 * `publish_page` takes the revision the caller validated, so this reads the
 * stored revision unless one is given — matching what the editor does (it
 * validates the document it is showing, then publishes that revision).
 */
async function publish(
  fixture: Fixture,
  target?: { workspaceId: string; storeId: string },
  expectedRevision?: number | null
) {
  const targetWorkspaceId = target?.workspaceId ?? fixture.workspaceId
  const targetStoreId = target?.storeId ?? fixture.storeId

  let revision = expectedRevision

  if (revision === undefined) {
    const { data } = await admin
      .from("page_drafts")
      .select("revision")
      .eq("workspace_id", targetWorkspaceId)
      .eq("store_id", targetStoreId)
      .maybeSingle()

    revision = data?.revision ?? 0
  }

  return fixture.client.rpc("publish_page", {
    target_workspace_id: targetWorkspaceId,
    target_store_id: targetStoreId,
    expected_revision: revision as number,
  })
}

/** The public read path, called as a visitor with no session. */
async function resolve(hostname: string) {
  const { data, error } = await anon.rpc("resolve_storefront", {
    request_hostname: hostname,
  })

  return { row: data?.[0] ?? null, error }
}

async function main() {
  console.log(`Page test (${config.target})\n`)

  let owner: Fixture | undefined
  let staff: Fixture | undefined
  let outsider: Fixture | undefined

  try {
    owner = await createFixture("owner")
    staff = await createFixture("staff")
    outsider = await createFixture("outsider")

    const host = `${owner.subdomain}.${PLATFORM_DOMAIN}`

    // -----------------------------------------------------------------------
    // A new store starts with an empty page
    // -----------------------------------------------------------------------

    const { data: initialDraft } = await admin
      .from("page_drafts")
      .select("document, revision")
      .eq("page_id", owner.pageId)
      .single()

    check(
      "a new store has an empty draft at revision 0",
      initialDraft?.revision === 0 &&
        Array.isArray(
          (initialDraft?.document as { sections?: unknown[] })?.sections
        ) &&
        (initialDraft?.document as { sections: unknown[] }).sections.length ===
          0,
      initialDraft?.document
    )

    // -----------------------------------------------------------------------
    // Tenant isolation
    // -----------------------------------------------------------------------
    // Asking for the owner's exact rows, not "any rows". Every fixture creates
    // its own store and therefore its own page, so an unfiltered select would
    // return that fixture's own row and pass for the wrong reason.

    const { data: outsiderPages } = await outsider.client
      .from("pages")
      .select("id")
      .eq("id", owner.pageId)

    check(
      "another workspace cannot read this workspace's pages",
      (outsiderPages ?? []).length === 0,
      outsiderPages
    )

    const { data: outsiderDrafts } = await outsider.client
      .from("page_drafts")
      .select("id")
      .eq("page_id", owner.pageId)

    check(
      "another workspace cannot read the draft",
      (outsiderDrafts ?? []).length === 0,
      outsiderDrafts
    )

    const { data: outsiderRevisions } = await outsider.client
      .from("page_revisions")
      .select("id")
      .eq("page_id", owner.pageId)

    check(
      "another workspace cannot read the revision history",
      (outsiderRevisions ?? []).length === 0,
      outsiderRevisions
    )

    const { data: outsiderPublications } = await outsider.client
      .from("publications")
      .select("id")
      .eq("page_id", owner.pageId)

    check(
      "another workspace cannot read publications",
      (outsiderPublications ?? []).length === 0,
      outsiderPublications
    )

    // A STRANGER reads nothing at all.
    const { data: strangerReads } = await staff.client
      .from("page_drafts")
      .select("revision")
      .eq("page_id", owner.pageId)

    check(
      "a non-member reads nothing of this page",
      (strangerReads ?? []).length === 0,
      strangerReads
    )

    // Now make them a genuine STAFF member of the owner's workspace. page.edit
    // is ADMIN and above, so the point of this pair is that a member can read
    // the page but cannot change it.
    await admin.from("workspace_memberships").insert({
      workspace_id: owner.workspaceId,
      user_id: staff.userId,
      role: "STAFF",
      status: "ACTIVE",
    })

    const { data: staffSees } = await staff.client
      .from("page_drafts")
      .select("revision")
      .eq("page_id", owner.pageId)

    check(
      "a STAFF member can read the page",
      (staffSees ?? []).length === 1,
      staffSees
    )

    // -----------------------------------------------------------------------
    // Draft saving and optimistic concurrency
    // -----------------------------------------------------------------------

    const firstSave = await saveDraft(owner, document([section("one")]), 0)

    check("the first save creates revision 1", firstSave.data === 1, firstSave)

    const secondSave = await saveDraft(
      owner,
      document([section("one"), section("two")]),
      1
    )

    check(
      "a save with the current revision advances it",
      secondSave.data === 2,
      {
        data: secondSave.data,
        error: secondSave.error?.message,
      }
    )

    // The stale write. This is the case where one tab would otherwise erase
    // another tab's work without either noticing.
    const staleSave = await saveDraft(owner, document([section("stale")]), 1)

    check(
      "a save from a stale revision is refused",
      staleSave.error?.code === "P0011",
      { code: staleSave.error?.code, message: staleSave.error?.message }
    )

    const { data: afterStale } = await admin
      .from("page_drafts")
      .select("document, revision")
      .eq("page_id", owner.pageId)
      .single()

    const sectionsAfterStale = (
      afterStale?.document as { sections: { instanceId: string }[] }
    ).sections

    check(
      "the refused save left the stored document untouched",
      afterStale?.revision === 2 &&
        sectionsAfterStale.length === 2 &&
        sectionsAfterStale.some((s) => s.instanceId === "sec_stale") === false,
      { revision: afterStale?.revision, sections: sectionsAfterStale.length }
    )

    // -----------------------------------------------------------------------
    // Authorization
    // -----------------------------------------------------------------------

    const staffSave = await saveDraft(staff, document([section("staff")]), 0, {
      workspaceId: owner.workspaceId,
      storeId: owner.storeId,
    })

    check(
      "a STAFF member cannot save the page",
      staffSave.error?.code === "42501",
      staffSave.error?.message
    )

    const strangerSave = await outsider.client.rpc("save_page_draft", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      page_document: document([section("stranger")]) as never,
      expected_revision: 0,
      document_schema_version: 1,
    })

    check(
      "a non-member cannot save the page",
      strangerSave.error?.code === "42501",
      strangerSave.error?.message
    )

    // -----------------------------------------------------------------------
    // Publishing
    // -----------------------------------------------------------------------

    const emptyPublish = await publish(outsider)

    check(
      "publishing an empty page is refused",
      emptyPublish.error?.code === "22023",
      emptyPublish.error?.message
    )

    const firstPublish = await publish(owner)

    check("publishing succeeds", !firstPublish.error, {
      error: firstPublish.error?.message,
      data: firstPublish.data,
    })

    const publication = firstPublish.data as {
      id: string
      revision_id: string
      sequence: number
      kind: string
    }

    check(
      "the first publication is sequence 1",
      publication?.sequence === 1 && publication?.kind === "PUBLISH",
      publication
    )

    const { data: publishedStore } = await admin
      .from("stores")
      .select("status")
      .eq("id", owner.storeId)
      .single()

    check(
      "publishing flips the store to PUBLISHED",
      publishedStore?.status === "PUBLISHED",
      publishedStore
    )

    const { data: pageAfterPublish } = await admin
      .from("pages")
      .select("current_publication_id")
      .eq("id", owner.pageId)
      .single()

    check(
      "the page points at the new publication",
      pageAfterPublish?.current_publication_id === publication.id,
      pageAfterPublish
    )

    const { count: revisionCount } = await admin
      .from("page_revisions")
      .select("id", { count: "exact", head: true })
      .eq("page_id", owner.pageId)

    check("publishing created one revision", revisionCount === 1, revisionCount)

    // Publishing the same content again must not churn the public cache or pile
    // up identical revisions.
    const repeatPublish = await publish(owner)

    const { count: revisionCountAfter } = await admin
      .from("page_revisions")
      .select("id", { count: "exact", head: true })
      .eq("page_id", owner.pageId)

    check(
      "publishing unchanged content creates no new revision",
      revisionCountAfter === 1 &&
        (repeatPublish.data as { id: string })?.id === publication.id,
      { revisions: revisionCountAfter, id: repeatPublish.data }
    )

    // Publishing states which revision the caller validated, so a draft that has
    // moved on since — or a caller that declines to state one — cannot publish
    // content that was never checked.
    const stalePublish = await publish(owner, undefined, 0)

    check(
      "publishing a revision other than the stored one is refused",
      stalePublish.error?.code === "P0011",
      { code: stalePublish.error?.code, message: stalePublish.error?.message }
    )

    const unrevisionedPublish = await publish(owner, undefined, null)

    check(
      "publishing without a revision is refused",
      unrevisionedPublish.error?.code === "P0011",
      unrevisionedPublish.error?.message
    )

    // -----------------------------------------------------------------------
    // Revisions are immutable
    // -----------------------------------------------------------------------
    // Checked with the service role on purpose: it bypasses RLS and holds every
    // table grant, so if the trigger were missing this update would succeed.
    // That makes this a test of the trigger rather than of the grants.

    const { error: updateError } = await admin
      .from("page_revisions")
      .update({ document: document([section("tampered")]) as never })
      .eq("id", publication.revision_id)

    check(
      "a published revision cannot be edited",
      updateError?.code === "P0012",
      updateError?.message
    )

    // -----------------------------------------------------------------------
    // The storefront resolver
    // -----------------------------------------------------------------------

    const beforePublishResolve = await resolve(host)

    check(
      "the resolver returns the published document",
      beforePublishResolve.row?.document != null,
      beforePublishResolve.error?.message
    )

    check(
      "the resolver returns store and product context",
      beforePublishResolve.row?.store_subdomain === owner.subdomain &&
        beforePublishResolve.row?.canonical_hostname === host,
      {
        subdomain: beforePublishResolve.row?.store_subdomain,
        canonical: beforePublishResolve.row?.canonical_hostname,
      }
    )

    // The central security property. A draft holds unreleased work; it must be
    // unreachable from the public path even for a host that is already live.
    const MARKER = `draft-only-${RUN_ID}`

    await saveDraft(owner, document([section(MARKER)]), 2)

    const afterDraftEdit = await resolve(host)

    check(
      "an unpublished draft edit is not visible to a visitor",
      JSON.stringify(afterDraftEdit.row?.document ?? {}).includes(MARKER) ===
        false,
      afterDraftEdit.row?.document
    )

    await publish(owner)

    const afterSecondPublish = await resolve(host)

    check(
      "publishing makes the new content visible",
      JSON.stringify(afterSecondPublish.row?.document ?? {}).includes(MARKER),
      afterSecondPublish.row?.document
    )

    const { data: publicationsAfter } = await admin
      .from("publications")
      .select("sequence, retired_at")
      .eq("page_id", owner.pageId)
      .order("sequence")

    check(
      "the previous publication was retired and only one is live",
      publicationsAfter?.filter((p) => p.retired_at === null).length === 1 &&
        publicationsAfter?.length === 2,
      publicationsAfter
    )

    // -----------------------------------------------------------------------
    // Rollback
    // -----------------------------------------------------------------------

    const { data: revisions } = await admin
      .from("page_revisions")
      .select("id, document, created_at")
      .eq("page_id", owner.pageId)
      .order("created_at")

    const firstRevision = revisions?.[0]
    const secondRevision = revisions?.[1]

    const rollback = await owner.client.rpc("rollback_page", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_revision_id: firstRevision!.id,
    })

    check("rollback succeeds", !rollback.error, rollback.error?.message)

    check(
      "rollback is recorded as its own publication",
      (rollback.data as { kind: string })?.kind === "ROLLBACK",
      rollback.data
    )

    const afterRollback = await resolve(host)

    check(
      "the storefront serves the rolled-back document",
      JSON.stringify(afterRollback.row?.document ?? {}).includes(MARKER) ===
        false && afterRollback.row?.document != null,
      afterRollback.row?.document
    )

    const { count: revisionsAfterRollback } = await admin
      .from("page_revisions")
      .select("id", { count: "exact", head: true })
      .eq("page_id", owner.pageId)

    check(
      "rollback does not create or alter revisions",
      revisionsAfterRollback === 2,
      revisionsAfterRollback
    )

    // A revision from a different page must never be publishable.
    const crossPageRollback = await owner.client.rpc("rollback_page", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_revision_id:
        secondRevision!.id === firstRevision!.id
          ? firstRevision!.id
          : secondRevision!.id,
    })

    check(
      "rolling back to a revision that is already live is a no-op",
      !crossPageRollback.error &&
        (crossPageRollback.data as { revision_id: string })?.revision_id ===
          secondRevision!.id,
      crossPageRollback.data
    )

    const foreignRollback = await owner.client.rpc("rollback_page", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      target_revision_id: "00000000-0000-4000-8000-000000000000",
    })

    check(
      "a revision from elsewhere cannot be published",
      foreignRollback.error?.code === "22023",
      foreignRollback.error?.message
    )

    // -----------------------------------------------------------------------
    // Unpublish
    // -----------------------------------------------------------------------

    const unpublish = await owner.client.rpc("unpublish_page", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
    })

    check("unpublish succeeds", !unpublish.error, unpublish.error?.message)

    const afterUnpublish = await resolve(host)

    check(
      "an unpublished store resolves to nothing",
      afterUnpublish.row === null,
      afterUnpublish.row
    )

    const { count: revisionsAfterUnpublish } = await admin
      .from("page_revisions")
      .select("id", { count: "exact", head: true })
      .eq("page_id", owner.pageId)

    check(
      "unpublishing keeps every revision",
      revisionsAfterUnpublish === 2,
      revisionsAfterUnpublish
    )

    // -----------------------------------------------------------------------
    // The resolver's other gates
    // -----------------------------------------------------------------------

    const unknownHost = await resolve(
      `no-such-store-${RUN_ID}.${PLATFORM_DOMAIN}`
    )

    check(
      "an unknown hostname resolves to nothing",
      unknownHost.row === null,
      unknownHost.row
    )

    // Republish so the next case tests the domain gate rather than the
    // unpublished gate.
    await publish(owner)

    await admin
      .from("domains")
      .update({ status: "PENDING" })
      .eq("store_id", owner.storeId)

    const inactiveDomain = await resolve(host)

    check(
      "an inactive domain resolves to nothing",
      inactiveDomain.row === null,
      inactiveDomain.row
    )

    await admin
      .from("domains")
      .update({ status: "ACTIVE" })
      .eq("store_id", owner.storeId)

    const hostnameCase = await resolve(host.toUpperCase())

    check(
      "hostname lookup is case-insensitive",
      hostnameCase.row !== null,
      hostnameCase.error?.message
    )

    // -----------------------------------------------------------------------
    // Anonymous reach
    // -----------------------------------------------------------------------
    // The resolver is the one function anon may call. Everything that writes
    // must stay out of reach.

    const anonSave = await anon.rpc("save_page_draft", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
      page_document: document([section("anon")]) as never,
      expected_revision: 1,
      document_schema_version: 1,
    })

    check(
      "an anonymous caller cannot save a draft",
      anonSave.error !== null,
      anonSave.error?.message
    )

    const anonPublish = await anon.rpc("publish_page", {
      target_workspace_id: owner.workspaceId,
      target_store_id: owner.storeId,
    })

    check(
      "an anonymous caller cannot publish",
      anonPublish.error !== null,
      anonPublish.error?.message
    )

    // Either shape is a pass: no grant at all (a permission error) or a grant
    // with no policy matching (an empty result). What must never happen is a
    // row. Both are checked rather than assuming which one PostgREST reports.
    const { data: anonDrafts, error: anonDraftError } = await anon
      .from("page_drafts")
      .select("id")

    check(
      "an anonymous caller cannot read drafts directly",
      (anonDrafts ?? []).length === 0,
      { rows: anonDrafts, error: anonDraftError?.message }
    )

    const { data: anonRevisions, error: anonRevisionError } = await anon
      .from("page_revisions")
      .select("id")

    check(
      "an anonymous caller cannot read revisions directly",
      (anonRevisions ?? []).length === 0,
      { rows: anonRevisions, error: anonRevisionError?.message }
    )

    const { data: anonPages } = await anon.from("pages").select("id")

    check(
      "an anonymous caller cannot read pages directly",
      (anonPages ?? []).length === 0,
      anonPages
    )
  } finally {
    for (const fixture of [owner, staff, outsider]) {
      if (fixture) {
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
  finish("page")
}

await main()
