/**
 * Pages, drafts, publishing and storefront resolution — Neon/PGlite port of
 * tests/isolation/pages.ts.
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
  userId: string
  workspaceId: string
  storeId: string
  subdomain: string
  pageId: string
  host: string
}

async function createFixture(db: IsolationDb, name: string): Promise<Fixture> {
  const user = await seedUser(db, {
    email: `page-${name}@example.com`,
    fullName: `${name} Tester`,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Co`,
    slug: `${name}-page-workspace`,
  })
  const subdomain = `${name}-page`
  const store = await createStoreFor(db, {
    userId: user.id,
    workspaceId: workspace.id,
    name: `${name} Store`,
    subdomain,
    currency: "BDT",
  })
  const page = await db.service(async (client) => {
    const result = await client.query(
      "select id::text as id from public.pages where store_id = $1",
      [store.id]
    )
    return result.rows[0] as { id: string } | undefined
  })
  if (!page) throw new Error("create_store did not create a page")

  return {
    userId: user.id,
    workspaceId: workspace.id,
    storeId: store.id,
    subdomain,
    pageId: page.id,
    host: `${subdomain}.${PLATFORM_DOMAIN}`,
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

async function saveDraft(
  db: IsolationDb,
  fixture: Fixture,
  doc: unknown,
  expectedRevision: number | null,
  target?: { workspaceId: string; storeId: string }
) {
  const workspaceId = target?.workspaceId ?? fixture.workspaceId
  const storeId = target?.storeId ?? fixture.storeId
  return attempt(() =>
    db.user(fixture.userId, fixture.workspaceId, async (client) => {
      const result = await client.query(
        "select public.save_page_draft($1, $2, $3::jsonb, $4, 1) as revision",
        [workspaceId, storeId, JSON.stringify(doc), expectedRevision]
      )
      return (result.rows[0] as { revision: number }).revision
    })
  )
}

async function publishPage(
  db: IsolationDb,
  fixture: Fixture,
  target?: { workspaceId: string; storeId: string },
  expectedRevision?: number | null
) {
  const workspaceId = target?.workspaceId ?? fixture.workspaceId
  const storeId = target?.storeId ?? fixture.storeId

  let revision = expectedRevision
  if (revision === undefined) {
    const row = await db.service(async (client) => {
      const result = await client.query(
        "select revision from public.page_drafts where workspace_id = $1 and store_id = $2",
        [workspaceId, storeId]
      )
      return result.rows[0] as { revision: number } | undefined
    })
    revision = row?.revision ?? 0
  }

  return attempt(() =>
    db.user(fixture.userId, fixture.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.publish_page($1, $2, $3)",
        [workspaceId, storeId, revision]
      )
      return result.rows[0] as {
        id: string
        revision_id: string
        sequence: number
        kind: string
      }
    })
  )
}

async function resolveStorefront(db: IsolationDb, hostname: string) {
  return db.publicActor(async (client) => {
    const result = await client.query(
      "select * from public.resolve_storefront($1)",
      [hostname]
    )
    return (result.rows[0] ?? null) as Record<string, unknown> | null
  })
}

withIsolationDb(async (db) => {
  const owner = await createFixture(db, "owner")
  const staff = await createFixture(db, "staff")
  const outsider = await createFixture(db, "outsider")

  const host = owner.host

  // -------------------------------------------------------------------------
  // A new store starts with an empty page
  // -------------------------------------------------------------------------

  const initialDraft = await db.service(async (client) => {
    const result = await client.query(
      "select document, revision from public.page_drafts where page_id = $1",
      [owner.pageId]
    )
    return result.rows[0] as
      | { document: { sections?: unknown[] }; revision: number }
      | undefined
  })
  check(
    "a new store has an empty draft at revision 0",
    initialDraft?.revision === 0 &&
      Array.isArray(initialDraft.document.sections) &&
      initialDraft.document.sections?.length === 0,
    initialDraft
  )

  // -------------------------------------------------------------------------
  // Tenant isolation
  // -------------------------------------------------------------------------

  const outsiderPages = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.pages where id = $1",
      [owner.pageId]
    )
    return result.rows
  })
  check(
    "another workspace cannot read this workspace's pages",
    outsiderPages.length === 0,
    outsiderPages
  )

  const outsiderDrafts = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.page_drafts where page_id = $1",
      [owner.pageId]
    )
    return result.rows
  })
  check(
    "another workspace cannot read the draft",
    outsiderDrafts.length === 0,
    outsiderDrafts
  )

  const outsiderRevisions = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.page_revisions where page_id = $1",
      [owner.pageId]
    )
    return result.rows
  })
  check(
    "another workspace cannot read the revision history",
    outsiderRevisions.length === 0,
    outsiderRevisions
  )

  const outsiderPublications = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.publications where page_id = $1",
      [owner.pageId]
    )
    return result.rows
  })
  check(
    "another workspace cannot read publications",
    outsiderPublications.length === 0,
    outsiderPublications
  )

  const strangerReads = await db.user(staff.userId, staff.workspaceId, async (client) => {
    const result = await client.query(
      "select revision from public.page_drafts where page_id = $1",
      [owner.pageId]
    )
    return result.rows
  })
  check(
    "a non-member reads nothing of this page",
    strangerReads.length === 0,
    strangerReads
  )

  await addMembership(db, {
    workspaceId: owner.workspaceId,
    userId: staff.userId,
    role: "STAFF",
  })

  const staffSees = await db.user(staff.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "select revision from public.page_drafts where page_id = $1",
      [owner.pageId]
    )
    return result.rows
  })
  check(
    "a STAFF member can read the page",
    staffSees.length === 1,
    staffSees
  )

  // -------------------------------------------------------------------------
  // Draft saving and optimistic concurrency
  // -------------------------------------------------------------------------

  const firstSave = await saveDraft(db, owner, document([section("one")]), 0)
  check("the first save creates revision 1", firstSave.ok && firstSave.value === 1, firstSave)

  const secondSave = await saveDraft(
    db,
    owner,
    document([section("one"), section("two")]),
    1
  )
  check(
    "a save with the current revision advances it",
    secondSave.ok && secondSave.value === 2,
    secondSave
  )

  const staleSave = await saveDraft(db, owner, document([section("stale")]), 1)
  check(
    "a save from a stale revision is refused",
    !staleSave.ok && staleSave.code === "P0011",
    staleSave
  )

  const afterStale = await db.service(async (client) => {
    const result = await client.query(
      "select document, revision from public.page_drafts where page_id = $1",
      [owner.pageId]
    )
    return result.rows[0] as
      | { document: { sections: { instanceId: string }[] }; revision: number }
      | undefined
  })
  const sectionsAfterStale = afterStale?.document.sections ?? []
  check(
    "the refused save left the stored document untouched",
    afterStale?.revision === 2 &&
      sectionsAfterStale.length === 2 &&
      !sectionsAfterStale.some((entry) => entry.instanceId === "sec_stale"),
    { revision: afterStale?.revision, sections: sectionsAfterStale.length }
  )

  // -------------------------------------------------------------------------
  // Authorization
  // -------------------------------------------------------------------------

  const staffSave = await saveDraft(
    db,
    staff,
    document([section("staff")]),
    0,
    { workspaceId: owner.workspaceId, storeId: owner.storeId }
  )
  check(
    "a STAFF member cannot save the page",
    !staffSave.ok && staffSave.code === "42501",
    staffSave
  )

  const strangerSave = await saveDraft(
    db,
    outsider,
    document([section("stranger")]),
    0,
    { workspaceId: owner.workspaceId, storeId: owner.storeId }
  )
  check(
    "a non-member cannot save the page",
    !strangerSave.ok && strangerSave.code === "42501",
    strangerSave
  )

  // -------------------------------------------------------------------------
  // Publishing
  // -------------------------------------------------------------------------

  const emptyPublish = await publishPage(db, outsider)
  check(
    "publishing an empty page is refused",
    !emptyPublish.ok && emptyPublish.code === "22023",
    emptyPublish
  )

  const firstPublish = await publishPage(db, owner)
  check("publishing succeeds", firstPublish.ok, firstPublish)
  if (!firstPublish.ok) return
  const publication = firstPublish.value

  check(
    "the first publication is sequence 1",
    publication.sequence === 1 && publication.kind === "PUBLISH",
    publication
  )

  const publishedStore = await db.service(async (client) => {
    const result = await client.query(
      "select status::text as status from public.stores where id = $1",
      [owner.storeId]
    )
    return result.rows[0] as { status: string } | undefined
  })
  check(
    "publishing flips the store to PUBLISHED",
    publishedStore?.status === "PUBLISHED",
    publishedStore
  )

  const pageAfterPublish = await db.service(async (client) => {
    const result = await client.query(
      "select current_publication_id::text as current_publication_id from public.pages where id = $1",
      [owner.pageId]
    )
    return result.rows[0] as { current_publication_id: string | null } | undefined
  })
  check(
    "the page points at the new publication",
    pageAfterPublish?.current_publication_id === publication.id,
    pageAfterPublish
  )

  const revisionCount = await db.scalar<number>(
    "select count(*)::int from public.page_revisions where page_id = $1",
    [owner.pageId]
  )
  check("publishing created one revision", revisionCount === 1, revisionCount)

  const repeatPublish = await publishPage(db, owner)
  const revisionCountAfter = await db.scalar<number>(
    "select count(*)::int from public.page_revisions where page_id = $1",
    [owner.pageId]
  )
  check(
    "publishing unchanged content creates no new revision",
    revisionCountAfter === 1 &&
      repeatPublish.ok &&
      repeatPublish.value.id === publication.id,
    { revisions: revisionCountAfter, repeat: repeatPublish }
  )

  const stalePublish = await publishPage(db, owner, undefined, 0)
  check(
    "publishing a revision other than the stored one is refused",
    !stalePublish.ok && stalePublish.code === "P0011",
    stalePublish
  )

  const unrevisionedPublish = await publishPage(db, owner, undefined, null)
  check(
    "publishing without a revision is refused",
    !unrevisionedPublish.ok && unrevisionedPublish.code === "P0011",
    unrevisionedPublish
  )

  // -------------------------------------------------------------------------
  // Revisions are immutable
  // -------------------------------------------------------------------------

  const updateRevision = await attempt(() =>
    db.service(async (client) => {
      await client.query(
        "update public.page_revisions set document = $1::jsonb where id = $2",
        [JSON.stringify(document([section("tampered")])), publication.revision_id]
      )
    })
  )
  check(
    "a published revision cannot be edited",
    !updateRevision.ok && updateRevision.code === "P0012",
    updateRevision
  )

  // -------------------------------------------------------------------------
  // The storefront resolver
  // -------------------------------------------------------------------------

  const publishedResolve = await resolveStorefront(db, host)
  check(
    "the resolver returns the published document",
    publishedResolve?.document != null,
    publishedResolve
  )
  check(
    "the resolver returns store and product context",
    publishedResolve?.store_subdomain === owner.subdomain &&
      publishedResolve?.canonical_hostname === host,
    {
      subdomain: publishedResolve?.store_subdomain,
      canonical: publishedResolve?.canonical_hostname,
    }
  )

  const MARKER = "draft-only-marker"
  await saveDraft(db, owner, document([section(MARKER)]), 2)
  const afterDraftEdit = await resolveStorefront(db, host)
  check(
    "an unpublished draft edit is not visible to a visitor",
    !JSON.stringify(afterDraftEdit?.document ?? {}).includes(MARKER),
    afterDraftEdit?.document
  )

  await publishPage(db, owner)
  const afterSecondPublish = await resolveStorefront(db, host)
  check(
    "publishing makes the new content visible",
    JSON.stringify(afterSecondPublish?.document ?? {}).includes(MARKER),
    afterSecondPublish?.document
  )

  const publicationsAfter = await db.service(async (client) => {
    const result = await client.query(
      `select sequence, retired_at from public.publications
       where page_id = $1 order by sequence`,
      [owner.pageId]
    )
    return result.rows as { sequence: number; retired_at: unknown }[]
  })
  check(
    "the previous publication was retired and only one is live",
    publicationsAfter.filter((row) => row.retired_at === null).length === 1 &&
      publicationsAfter.length === 2,
    publicationsAfter
  )

  // -------------------------------------------------------------------------
  // Rollback
  // -------------------------------------------------------------------------

  const revisions = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, document, created_at, source_draft_revision
       from public.page_revisions where page_id = $1
       order by created_at asc, source_draft_revision asc`,
      [owner.pageId]
    )
    return result.rows as { id: string; document: unknown }[]
  })
  const firstRevision = revisions[0]
  const secondRevision = revisions[1]

  const rollback = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.rollback_page($1, $2, $3)",
        [owner.workspaceId, owner.storeId, firstRevision!.id]
      )
      return result.rows[0] as { kind: string; revision_id: string }
    })
  )
  check("rollback succeeds", rollback.ok, rollback)
  check(
    "rollback is recorded as its own publication",
    rollback.ok && rollback.value.kind === "ROLLBACK",
    rollback
  )

  const afterRollback = await resolveStorefront(db, host)
  check(
    "the storefront serves the rolled-back document",
    afterRollback?.document != null &&
      !JSON.stringify(afterRollback.document).includes(MARKER),
    afterRollback?.document
  )

  const revisionsAfterRollback = await db.scalar<number>(
    "select count(*)::int from public.page_revisions where page_id = $1",
    [owner.pageId]
  )
  check(
    "rollback does not create or alter revisions",
    revisionsAfterRollback === 2,
    revisionsAfterRollback
  )

  const secondRollback = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      const result = await client.query(
        "select * from public.rollback_page($1, $2, $3)",
        [
          owner.workspaceId,
          owner.storeId,
          secondRevision!.id === firstRevision!.id
            ? firstRevision!.id
            : secondRevision!.id,
        ]
      )
      return result.rows[0] as { revision_id: string }
    })
  )
  check(
    "rolling back to the other revision publishes it",
    secondRollback.ok &&
      secondRollback.value.revision_id === secondRevision!.id,
    secondRollback
  )

  const foreignRollback = await expectCode(
    () =>
      db.user(owner.userId, owner.workspaceId, async (client) => {
        await client.query(
          "select public.rollback_page($1, $2, $3)",
          [owner.workspaceId, owner.storeId, "00000000-0000-4000-8000-000000000000"]
        )
      }),
    "22023"
  )
  check(
    "a revision from elsewhere cannot be published",
    foreignRollback.ok,
    foreignRollback.error
  )

  // -------------------------------------------------------------------------
  // Unpublish
  // -------------------------------------------------------------------------

  const unpublish = await attempt(() =>
    db.user(owner.userId, owner.workspaceId, async (client) => {
      await client.query("select public.unpublish_page($1, $2)", [
        owner.workspaceId,
        owner.storeId,
      ])
    })
  )
  check("unpublish succeeds", unpublish.ok, unpublish)

  const afterUnpublish = await resolveStorefront(db, host)
  check(
    "an unpublished store resolves to nothing",
    afterUnpublish === null,
    afterUnpublish
  )

  const revisionsAfterUnpublish = await db.scalar<number>(
    "select count(*)::int from public.page_revisions where page_id = $1",
    [owner.pageId]
  )
  check(
    "unpublishing keeps every revision",
    revisionsAfterUnpublish === 2,
    revisionsAfterUnpublish
  )

  // -------------------------------------------------------------------------
  // The resolver's other gates
  // -------------------------------------------------------------------------

  const unknownHost = await resolveStorefront(db, "no-such-store.bikry.store")
  check("an unknown hostname resolves to nothing", unknownHost === null, unknownHost)

  await publishPage(db, owner)
  await db.service(async (client) => {
    await client.query(
      "update public.domains set status = 'PENDING' where store_id = $1",
      [owner.storeId]
    )
  })
  const inactiveDomain = await resolveStorefront(db, host)
  check(
    "an inactive domain resolves to nothing",
    inactiveDomain === null,
    inactiveDomain
  )

  await db.service(async (client) => {
    await client.query(
      "update public.domains set status = 'ACTIVE' where store_id = $1",
      [owner.storeId]
    )
  })
  const hostnameCase = await resolveStorefront(db, host.toUpperCase())
  check(
    "hostname lookup is case-insensitive",
    hostnameCase !== null,
    hostnameCase
  )

  // -------------------------------------------------------------------------
  // Anonymous reach
  // -------------------------------------------------------------------------

  const anonSave = await attempt(() =>
    db.publicActor(async (client) => {
      await client.query(
        "select public.save_page_draft($1, $2, $3::jsonb, 1, 1)",
        [
          owner.workspaceId,
          owner.storeId,
          JSON.stringify(document([section("anon")])),
        ]
      )
    })
  )
  check(
    "an anonymous caller cannot save a draft",
    !anonSave.ok,
    anonSave.ok ? "succeeded" : anonSave.code
  )

  const anonPublish = await attempt(() =>
    db.publicActor(async (client) => {
      await client.query("select public.publish_page($1, $2, 3)", [
        owner.workspaceId,
        owner.storeId,
      ])
    })
  )
  check(
    "an anonymous caller cannot publish",
    !anonPublish.ok,
    anonPublish.ok ? "succeeded" : anonPublish.code
  )

  const anonDrafts = await db.publicActor(async (client) => {
    const result = await client.query("select id from public.page_drafts")
    return result.rows
  })
  check(
    "an anonymous caller cannot read drafts directly",
    anonDrafts.length === 0,
    anonDrafts
  )

  const anonRevisions = await db.publicActor(async (client) => {
    const result = await client.query("select id from public.page_revisions")
    return result.rows
  })
  check(
    "an anonymous caller cannot read revisions directly",
    anonRevisions.length === 0,
    anonRevisions
  )

  const anonPages = await db.publicActor(async (client) => {
    const result = await client.query("select id from public.pages")
    return result.rows
  })
  check(
    "an anonymous caller cannot read pages directly",
    anonPages.length === 0,
    anonPages
  )

  finish("pages")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
