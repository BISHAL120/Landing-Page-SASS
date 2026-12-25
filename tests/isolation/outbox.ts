/**
 * The outbox lease.
 *
 * The bug this exists for: `claim_outbox_events` marked rows PROCESSING and
 * pushed `available_at` into the future, promising that "a crashed drain's work
 * comes back on its own" - but it only ever selected PENDING and FAILED rows, so
 * a row a dead consumer left PROCESSING was invisible forever. A merchant never
 * received the email for a sale, and the health probe reported HEALTHY.
 *
 * The claim is global - it has no per-workspace filter - so this suite works by
 * membership rather than by expecting an empty or exact batch: the development
 * project already holds other rows, and a test that assumed a quiet queue would
 * fail for reasons that have nothing to do with the lease. The event under test
 * is given the oldest `available_at`, which makes it the first the claim returns
 * regardless of what else is waiting.
 *
 *   pnpm legacy:outbox
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "outbox-test-password-1234"

/** Older than anything real, so the claim returns this event first. */
const OLDEST = "2000-01-01T00:00:00.000Z"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type OutboxRow = { id: string; status: string; attempts: number }

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
}

async function createFixture(): Promise<Fixture> {
  const email = `outbox-${RUN_ID}@example.com`

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: "Outbox Tester" },
  })

  if (error || !created.user) {
    throw new Error(`could not create the user: ${error?.message}`)
  }

  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  })

  if (signInError) {
    throw new Error(`could not sign in: ${signInError.message}`)
  }

  const { data: workspace, error: workspaceError } = await client.rpc(
    "create_workspace",
    { workspace_name: "Outbox Workspace", workspace_slug: `outbox-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create the workspace: ${workspaceError?.message}`)
  }

  return { userId: created.user.id, client, workspaceId: workspace.id }
}

function ids(rows: unknown): string[] {
  return (rows as OutboxRow[] | null | undefined)?.map((row) => row.id) ?? []
}

async function main() {
  console.log(`Outbox test (${config.target})\n`)

  let fixture: Fixture | undefined
  const eventIds: string[] = []

  try {
    fixture = await createFixture()

    const insertEvent = async (key: string): Promise<string> => {
      const { data, error } = await admin
        .from("tenant_outbox_events")
        .insert({
          workspace_id: fixture!.workspaceId,
          topic: "order.paid",
          payload: { orderId: `order-${key}` },
          idempotency_key: `outbox-${key}-${RUN_ID}`,
          available_at: OLDEST,
        })
        .select("id")
        .single()

      if (error || !data) {
        throw new Error(`could not insert the event: ${error?.message}`)
      }

      eventIds.push(data.id)

      return data.id
    }

    /** Puts an event's lease in the past, as a crashed drain's would be. */
    const expireLease = async (eventId: string): Promise<void> => {
      const { error } = await admin
        .from("tenant_outbox_events")
        .update({ available_at: OLDEST })
        .eq("id", eventId)

      if (error) {
        throw new Error(`could not expire the lease: ${error.message}`)
      }
    }

    // -----------------------------------------------------------------------
    // The lease
    // -----------------------------------------------------------------------

    const eventId = await insertEvent("lease")

    const first = await admin.rpc("claim_outbox_events", { p_limit: 1 })
    const claimed = ((first.data ?? []) as OutboxRow[])[0]

    check(
      "a pending event is claimed and marked processing",
      claimed?.id === eventId && claimed?.status === "PROCESSING" && claimed?.attempts === 1,
      claimed
    )

    // The lease is what stops a second drain sending the same email.
    const second = await admin.rpc("claim_outbox_events", { p_limit: 1 })

    check(
      "an event inside its lease is not claimed again",
      ids(second.data).includes(eventId) === false,
      ids(second.data)
    )

    // The regression: a drain that died mid-send leaves the row PROCESSING, and
    // once the lease lapses it has to come back on its own.
    await expireLease(eventId)

    const third = await admin.rpc("claim_outbox_events", { p_limit: 1 })
    const reclaimed = ((third.data ?? []) as OutboxRow[])[0]

    check(
      "an expired lease returns the event rather than stranding it",
      reclaimed?.id === eventId && reclaimed?.attempts === 2,
      reclaimed
    )

    const settled = await admin.rpc("settle_outbox_event", {
      p_event_id: eventId,
      p_delivered: true,
    })

    check(
      "a delivered event is recorded as delivered",
      settled.data?.status === "DELIVERED",
      settled.data
    )

    // -----------------------------------------------------------------------
    // The attempt ceiling
    // -----------------------------------------------------------------------

    const exhaustedId = await insertEvent("exhausted")

    await admin
      .from("tenant_outbox_events")
      .update({ attempts: 5, available_at: OLDEST })
      .eq("id", exhaustedId)

    const exhausted = await admin.rpc("claim_outbox_events", { p_limit: 50 })

    check(
      "an event that has spent its attempts is never claimed",
      ids(exhausted.data).includes(exhaustedId) === false,
      ids(exhausted.data).length
    )

    // -----------------------------------------------------------------------
    // A row claimed and then never settled
    // -----------------------------------------------------------------------
    //
    // The one state the claim cannot recover from: attempts spent (so it is never
    // claimed again) and a lapsed lease (so nothing is coming back for it). Left
    // alone it stays PROCESSING forever and the health probe counts it as queued.

    const strandedId = await insertEvent("stranded")

    await admin
      .from("tenant_outbox_events")
      .update({ attempts: 5, status: "PROCESSING", available_at: OLDEST })
      .eq("id", strandedId)

    // The same spent-attempt state with a lease that lapsed a moment ago: an
    // attempt that is slow rather than dead. It must not be written off under a
    // consumer that is still working on it, which is what the grace is for.
    const slowId = await insertEvent("slow")

    await admin
      .from("tenant_outbox_events")
      .update({
        attempts: 5,
        status: "PROCESSING",
        available_at: new Date(Date.now() - 5_000).toISOString(),
      })
      .eq("id", slowId)

    const writtenOff = await admin.rpc("dead_letter_orphaned_outbox_events", {
      p_grace: "10 minutes",
    })

    // Counted by membership, not by an exact number: the sweep is global, like the
    // claim above, so it also writes off any other stranded row the project is
    // holding - which is the point of it.
    check(
      "a stranded event is written off rather than left queued forever",
      !writtenOff.error && (writtenOff.data ?? 0) >= 1,
      writtenOff.error?.message ?? writtenOff.data
    )

    const { data: afterWriteOff } = await admin
      .from("tenant_outbox_events")
      .select("id, status, last_error")
      .in("id", [strandedId, slowId])

    const stranded = afterWriteOff?.find((row) => row.id === strandedId)
    const slow = afterWriteOff?.find((row) => row.id === slowId)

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

    // Written off is not thrown away: it is what makes the row visible, so the
    // health probe can report it and an operator can requeue it.
    check(
      "a merchant cannot run the sweep",
      Boolean(
        (
          await fixture.client.rpc("dead_letter_orphaned_outbox_events")
        ).error
      )
    )

    // -----------------------------------------------------------------------
    // Privilege
    // -----------------------------------------------------------------------

    const asMerchant = await fixture.client.rpc("claim_outbox_events", { p_limit: 1 })

    check(
      "a merchant cannot drive the outbox",
      Boolean(asMerchant.error),
      asMerchant.error?.code ?? asMerchant.error?.message
    )
  } finally {
    if (eventIds.length > 0) {
      await admin.from("tenant_outbox_events").delete().in("id", eventIds)
    }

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

  console.log()
  finish("outbox")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
