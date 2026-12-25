/**
 * Alert ledger — Neon/PGlite port of tests/isolation/alerts.ts.
 */
import {
  attempt,
  createChecker,
  expectCode,
  grantPlatformAdmin,
  seedUser,
  withIsolationDb,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()
const COMPONENT = "test-component"

async function recordAlert(
  db: IsolationDb,
  actor: "service" | "merchant",
  userId: string | undefined,
  workspaceId: string | undefined,
  severity: string,
  detail: string
) {
  const run = async (client: Parameters<Parameters<typeof db.actor>[1]>[0]) => {
    const result = await client.query(
      "select public.record_platform_alert($1, $2, $3) as outcome",
      [COMPONENT, severity, detail]
    )
    return (result.rows[0] as { outcome: string }).outcome
  }
  return actor === "service"
    ? db.service(run)
    : db.user(userId!, workspaceId, run)
}

async function openRow(db: IsolationDb) {
  return db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, status::text as status, detail
       from public.platform_alerts
       where component = $1 and status = 'OPEN'`,
      [COMPONENT]
    )
    return result.rows[0] as
      | { id: string; status: string; detail: string }
      | undefined
  })
}

withIsolationDb(async (db) => {
  const merchant = await seedUser(db, {
    email: "alert-merchant@example.com",
    fullName: "Merchant Tester",
  })
  const operator = await seedUser(db, {
    email: "alert-operator@example.com",
    fullName: "Operator Tester",
  })
  await grantPlatformAdmin(db, operator.id, operator.email, "alert test")

  // A client cannot drive the ledger; only the sweep can.
  const merchantRecord = await expectCode(
    () =>
      recordAlert(db, "merchant", merchant.id, undefined, "PAGE", "from a merchant"),
    "42501"
  )
  check(
    "a merchant cannot record an alert",
    merchantRecord.ok,
    merchantRecord.error
  )

  const opened = await recordAlert(
    db,
    "service",
    undefined,
    undefined,
    "PAGE",
    "first sighting"
  )
  check("a new problem opens an alert", opened === "OPENED", opened)

  const again = await recordAlert(
    db,
    "service",
    undefined,
    undefined,
    "PAGE",
    "still broken"
  )
  const openRows = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, detail from public.platform_alerts
       where component = $1 and status = 'OPEN'`,
      [COMPONENT]
    )
    return result.rows as { id: string; detail: string }[]
  })
  check(
    "a repeated problem refreshes the open alert rather than opening another",
    again === "UPDATED" && openRows.length === 1,
    { again, openRows }
  )
  check(
    "the refresh updates the detail",
    openRows[0]?.detail === "still broken",
    openRows[0]?.detail
  )

  const badSeverity = await expectCode(
    () => recordAlert(db, "service", undefined, undefined, "LOUD", "x"),
    "22023"
  )
  check("an unknown severity is refused", badSeverity.ok, badSeverity.error)

  const resolved = await db.service(async (client) => {
    const result = await client.query(
      "select public.resolve_platform_alert($1) as outcome",
      [COMPONENT]
    )
    return (result.rows[0] as { outcome: string }).outcome
  })
  const row = await openRow(db)
  check(
    "resolving closes the open alert",
    resolved === "RESOLVED" && row === undefined,
    { resolved, row }
  )

  const resolvedDetail = await db.service(async (client) => {
    const result = await client.query(
      `select status::text as status, resolved_at from public.platform_alerts
       where component = $1`,
      [COMPONENT]
    )
    return result.rows[0] as { status: string; resolved_at: unknown }
  })
  check(
    "the resolved alert keeps the time it resolved",
    resolvedDetail.status === "RESOLVED" && resolvedDetail.resolved_at !== null,
    resolvedDetail
  )

  const resolveAgain = await db.service(async (client) => {
    const result = await client.query(
      "select public.resolve_platform_alert($1) as outcome",
      [COMPONENT]
    )
    return (result.rows[0] as { outcome: string }).outcome
  })
  check("resolving with nothing open is a no-op", resolveAgain === "NONE", resolveAgain)

  await recordAlert(db, "service", undefined, undefined, "TICKET", "second incident")
  const allRows = await db.service(async (client) => {
    const result = await client.query(
      `select id::text as id, status::text as status, severity::text as severity
       from public.platform_alerts where component = $1`,
      [COMPONENT]
    )
    return result.rows as { status: string; severity: string }[]
  })
  check(
    "a problem after a resolution opens a new alert and keeps the history",
    allRows.length === 2 &&
      allRows.filter((entry) => entry.status === "OPEN").length === 1,
    allRows
  )

  const open = await openRow(db)

  const merchantAck = await expectCode(
    () =>
      db.user(merchant.id, undefined, async (client) => {
        await client.query("select public.acknowledge_platform_alert($1, $2)", [
          open?.id ?? "",
          "looking into it",
        ])
      }),
    "42501"
  )
  check(
    "a merchant cannot acknowledge an alert",
    merchantAck.ok,
    merchantAck.error
  )

  const noReason = await expectCode(
    () =>
      db.user(operator.id, undefined, async (client) => {
        await client.query("select public.acknowledge_platform_alert($1, $2)", [
          open?.id ?? "",
          "   ",
        ])
      }),
    "22023"
  )
  check("an acknowledgement needs a reason", noReason.ok, noReason.error)

  const ack = await attempt(() =>
    db.user(operator.id, undefined, async (client) => {
      await client.query("select public.acknowledge_platform_alert($1, $2)", [
        open?.id ?? "",
        "triaged, known cause",
      ])
    })
  )
  const acknowledged = await db.service(async (client) => {
    const result = await client.query(
      `select acknowledged_at, acknowledged_by::text as acknowledged_by
       from public.platform_alerts where id = $1`,
      [open?.id ?? ""]
    )
    return result.rows[0] as {
      acknowledged_at: unknown
      acknowledged_by: string | null
    }
  })
  check(
    "an operator can acknowledge, recorded with who",
    ack.ok &&
      acknowledged.acknowledged_at !== null &&
      acknowledged.acknowledged_by === operator.id,
    { ack, acknowledged }
  )

  const audit = await db.service(async (client) => {
    const result = await client.query(
      `select action, details from public.platform_audit_log
       where action = 'alert.acknowledged' and target_id = $1`,
      [open?.id ?? ""]
    )
    return result.rows as { action: string; details: { reason?: string } }[]
  })
  check(
    "the acknowledgement is audited with its reason",
    audit.length === 1 && audit[0]?.details?.reason === "triaged, known cause",
    audit
  )

  const secondAck = await expectCode(
    () =>
      db.user(operator.id, undefined, async (client) => {
        await client.query("select public.acknowledge_platform_alert($1, $2)", [
          open?.id ?? "",
          "again",
        ])
      }),
    "22023"
  )
  check(
    "an acknowledged alert cannot be acknowledged twice",
    secondAck.ok,
    secondAck.error
  )

  const merchantRows = await db.user(merchant.id, undefined, async (client) => {
    const result = await client.query("select id from public.platform_alerts")
    return result.rows
  })
  check(
    "a merchant reads no platform alerts",
    merchantRows.length === 0,
    merchantRows
  )

  const operatorRows = await db.user(operator.id, undefined, async (client) => {
    const result = await client.query(
      "select id from public.platform_alerts where id = $1",
      [open?.id ?? ""]
    )
    return result.rows
  })
  check(
    "an operator reads the ledger",
    operatorRows.length === 1,
    operatorRows
  )

  finish("alerts")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
