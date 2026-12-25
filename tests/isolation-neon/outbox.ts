/**
 * Outbox lease — Neon/PGlite port of tests/isolation/outbox.ts.
 */
import {
  attempt,
  createChecker,
  createWorkspaceFor,
  expectCode,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()
const OLDEST = "2000-01-01T00:00:00.000Z"

type OutboxRow = { id: string; status: string; attempts: number }

async function insertEvent(
  db: IsolationDb,
  workspaceId: string,
  key: string
): Promise<string> {
  return db.service(async (client) => {
    const result = await client.query(
      `insert into public.tenant_outbox_events
         (workspace_id, topic, payload, idempotency_key, available_at)
       values ($1, 'order.paid', $2::jsonb, $3, $4)
       returning id::text as id`,
      [workspaceId, JSON.stringify({ orderId: `order-${key}` }), `outbox-${key}`, OLDEST]
    )
    return (result.rows[0] as { id: string }).id
  })
}

async function claim(db: IsolationDb, limit: number) {
  return db.service(async (client) => {
    const result = await client.query(
      "select * from public.claim_outbox_events($1)",
      [limit]
    )
    return result.rows as OutboxRow[]
  })
}

withIsolationDb(async (db) => {
  const user = await seedUser(db, {
    email: "outbox@example.com",
    fullName: "Outbox Tester",
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: "Outbox Workspace",
    slug: "outbox-workspace",
  })

  const eventId = await insertEvent(db, workspace.id, "lease")

  const first = await claim(db, 1)
  const claimed = first[0]
  check(
    "a pending event is claimed and marked processing",
    claimed?.id === eventId &&
      claimed.status === "PROCESSING" &&
      claimed.attempts === 1,
    claimed
  )

  const second = await claim(db, 1)
  check(
    "an event inside its lease is not claimed again",
    second.some((row) => row.id === eventId) === false,
    second.map((row) => row.id)
  )

  await db.service(async (client) => {
    await client.query(
      "update public.tenant_outbox_events set available_at = $1 where id = $2",
      [OLDEST, eventId]
    )
  })

  const third = await claim(db, 1)
  const reclaimed = third[0]
  check(
    "an expired lease returns the event rather than stranding it",
    reclaimed?.id === eventId && reclaimed.attempts === 2,
    reclaimed
  )

  const settled = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.settle_outbox_event($1, true, null)",
      [eventId]
    )
    return result.rows[0] as OutboxRow
  })
  check(
    "a delivered event is recorded as delivered",
    settled.status === "DELIVERED",
    settled
  )

  // The attempt ceiling.
  const exhaustedId = await insertEvent(db, workspace.id, "exhausted")
  await db.service(async (client) => {
    await client.query(
      "update public.tenant_outbox_events set attempts = 5, available_at = $1 where id = $2",
      [OLDEST, exhaustedId]
    )
  })
  const exhausted = await claim(db, 50)
  check(
    "an event that has spent its attempts is never claimed",
    exhausted.some((row) => row.id === exhaustedId) === false,
    exhausted.length
  )

  // A row claimed and then never settled.
  const strandedId = await insertEvent(db, workspace.id, "stranded")
  await db.service(async (client) => {
    await client.query(
      `update public.tenant_outbox_events
       set attempts = 5, status = 'PROCESSING', available_at = $1
       where id = $2`,
      [OLDEST, strandedId]
    )
  })

  const slowId = await insertEvent(db, workspace.id, "slow")
  await db.service(async (client) => {
    await client.query(
      `update public.tenant_outbox_events
       set attempts = 5, status = 'PROCESSING', available_at = now() - interval '5 seconds'
       where id = $1`,
      [slowId]
    )
  })

  const writtenOff = await attempt(() =>
    db.service(async (client) => {
      const result = await client.query(
        "select public.dead_letter_orphaned_outbox_events('10 minutes') as count"
      )
      return Number((result.rows[0] as { count: number }).count)
    })
  )
  check(
    "a stranded event is written off rather than left queued forever",
    writtenOff.ok && writtenOff.value >= 1,
    writtenOff
  )

  const rowsAfter = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, status::text as status, last_error
       from public.tenant_outbox_events where id = any($1::uuid[])`,
      [[strandedId, slowId]]
    )
    return result.rows as {
      id: string
      status: string
      last_error: string | null
    }[]
  })
  const stranded = rowsAfter.find((row) => row.id === strandedId)
  const slow = rowsAfter.find((row) => row.id === slowId)
  check(
    "the written-off event is a dead letter with a reason",
    stranded?.status === "DEAD_LETTER" && Boolean(stranded?.last_error),
    stranded
  )
  check(
    "an event inside the grace is left for its consumer",
    slow?.status === "PROCESSING",
    slow
  )

  const merchantSweep = await expectCode(
    () =>
      db.user(user.id, workspace.id, async (client) => {
        await client.query(
          "select public.dead_letter_orphaned_outbox_events('10 minutes')"
        )
      }),
    "42501"
  )
  check(
    "a merchant cannot run the sweep",
    merchantSweep.ok,
    merchantSweep.error
  )

  const asMerchant = await expectCode(
    () =>
      db.user(user.id, workspace.id, async (client) => {
        await client.query("select * from public.claim_outbox_events(1)")
      }),
    "42501"
  )
  check("a merchant cannot drive the outbox", asMerchant.ok, asMerchant.error)

  finish("outbox")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
