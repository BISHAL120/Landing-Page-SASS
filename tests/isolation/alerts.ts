/**
 * The alert ledger: dedup, transitions, acknowledgement and access.
 *
 * The cases that matter are the ones that turn alerting into noise or into
 * silence: a component that opens a second alert while one is already open, a
 * merchant who can read platform alerts, or an acknowledgement with no reason
 * that nobody can explain later.
 *
 *   pnpm legacy:alerts
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "alert-test-password-1234"
const COMPONENT = `test-component-${RUN_ID}`

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

async function createUser(name: string) {
  const email = `alert-${name}-${RUN_ID}@example.com`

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

  return { userId: created.user.id, email, client }
}

async function openRow(): Promise<{ id: string; status: string } | null> {
  const { data } = await admin
    .from("platform_alerts")
    .select("id, status")
    .eq("component", COMPONENT)
    .eq("status", "OPEN")
    .maybeSingle()

  return data
}

async function main() {
  console.log(`Alert test (${config.target})\n`)

  let merchant: SupabaseClient | undefined
  let merchantId: string | undefined
  let operatorId: string | undefined
  let operatorEmail: string | undefined

  try {
    const merchantUser = await createUser("merchant")
    const operatorUser = await createUser("operator")

    merchant = merchantUser.client
    merchantId = merchantUser.userId
    operatorId = operatorUser.userId
    operatorEmail = operatorUser.email

    // -----------------------------------------------------------------------
    // Recording and dedup
    // -----------------------------------------------------------------------

    // A client cannot drive the ledger; only the sweep can.
    const { error: merchantRecordError } = await merchant.rpc(
      "record_platform_alert",
      { p_component: COMPONENT, p_severity: "PAGE", p_detail: "from a merchant" }
    )

    check(
      "a merchant cannot record an alert",
      Boolean(merchantRecordError),
      merchantRecordError?.code ?? merchantRecordError?.message
    )

    const { data: opened } = await admin.rpc("record_platform_alert", {
      p_component: COMPONENT,
      p_severity: "PAGE",
      p_detail: "first sighting",
    })

    check("a new problem opens an alert", opened === "OPENED", opened)

    const { data: again } = await admin.rpc("record_platform_alert", {
      p_component: COMPONENT,
      p_severity: "PAGE",
      p_detail: "still broken",
    })

    const { data: openRows } = await admin
      .from("platform_alerts")
      .select("id, detail")
      .eq("component", COMPONENT)
      .eq("status", "OPEN")

    check(
      "a repeated problem refreshes the open alert rather than opening another",
      again === "UPDATED" && (openRows ?? []).length === 1,
      { again, openRows }
    )

    check(
      "the refresh updates the detail",
      openRows?.[0]?.detail === "still broken",
      openRows?.[0]?.detail
    )

    const { error: badSeverityError } = await admin.rpc("record_platform_alert", {
      p_component: COMPONENT,
      p_severity: "LOUD",
      p_detail: "x",
    })

    check(
      "an unknown severity is refused",
      badSeverityError?.code === "22023",
      badSeverityError?.code ?? badSeverityError?.message
    )

    // -----------------------------------------------------------------------
    // Resolving
    // -----------------------------------------------------------------------

    const { data: resolved } = await admin.rpc("resolve_platform_alert", {
      p_component: COMPONENT,
    })

    const row = await openRow()

    check(
      "resolving closes the open alert",
      resolved === "RESOLVED" && row === null,
      { resolved, row }
    )

    const { data: resolvedDetail } = await admin
      .from("platform_alerts")
      .select("status, resolved_at")
      .eq("component", COMPONENT)
      .single()

    check(
      "the resolved alert keeps the time it resolved",
      resolvedDetail?.status === "RESOLVED" && resolvedDetail?.resolved_at !== null,
      resolvedDetail
    )

    const { data: resolveAgain } = await admin.rpc("resolve_platform_alert", {
      p_component: COMPONENT,
    })

    check(
      "resolving with nothing open is a no-op",
      resolveAgain === "NONE",
      resolveAgain
    )

    // The next problem is a new row: the history is not overwritten.
    await admin.rpc("record_platform_alert", {
      p_component: COMPONENT,
      p_severity: "TICKET",
      p_detail: "second incident",
    })

    const { data: allRows } = await admin
      .from("platform_alerts")
      .select("id, status, severity")
      .eq("component", COMPONENT)

    check(
      "a problem after a resolution opens a new alert and keeps the history",
      (allRows ?? []).length === 2 &&
        (allRows ?? []).filter((entry) => entry.status === "OPEN").length === 1,
      allRows
    )

    // -----------------------------------------------------------------------
    // Acknowledgement
    // -----------------------------------------------------------------------

    const open = await openRow()

    const { error: merchantAckError } = await merchant.rpc(
      "acknowledge_platform_alert",
      { p_alert_id: open?.id, p_reason: "looking into it" }
    )

    check(
      "a merchant cannot acknowledge an alert",
      merchantAckError?.code === "42501",
      merchantAckError?.code ?? merchantAckError?.message
    )

    const { error: grantError } = await admin.from("platform_admins").insert({
      user_id: operatorId,
      email: operatorEmail,
      note: "alert test",
    })

    if (grantError) {
      throw new Error(`could not grant the operator: ${grantError.message}`)
    }

    const { error: noReasonError } = await operatorUser.client.rpc(
      "acknowledge_platform_alert",
      { p_alert_id: open?.id, p_reason: "   " }
    )

    check(
      "an acknowledgement needs a reason",
      noReasonError?.code === "22023",
      noReasonError?.code ?? noReasonError?.message
    )

    const { error: ackError } = await operatorUser.client.rpc(
      "acknowledge_platform_alert",
      { p_alert_id: open?.id, p_reason: "triaged, known cause" }
    )

    const { data: acknowledged } = await admin
      .from("platform_alerts")
      .select("acknowledged_at, acknowledged_by")
      .eq("id", open?.id ?? "")
      .single()

    check(
      "an operator can acknowledge, recorded with who",
      !ackError &&
        acknowledged?.acknowledged_at !== null &&
        acknowledged?.acknowledged_by === operatorId,
      { error: ackError?.message, acknowledged }
    )

    const { data: audit } = await admin
      .from("platform_audit_log")
      .select("action, details")
      .eq("action", "alert.acknowledged")
      .eq("target_id", open?.id ?? "")

    check(
      "the acknowledgement is audited with its reason",
      (audit ?? []).length === 1 &&
        (audit?.[0]?.details as { reason?: string } | null)?.reason ===
          "triaged, known cause",
      audit
    )

    const { error: secondAckError } = await operatorUser.client.rpc(
      "acknowledge_platform_alert",
      { p_alert_id: open?.id, p_reason: "again" }
    )

    check(
      "an acknowledged alert cannot be acknowledged twice",
      secondAckError?.code === "22023",
      secondAckError?.code ?? secondAckError?.message
    )

    // -----------------------------------------------------------------------
    // Access
    // -----------------------------------------------------------------------

    const { data: merchantRows } = await merchant
      .from("platform_alerts")
      .select("id")

    check(
      "a merchant reads no platform alerts",
      (merchantRows ?? []).length === 0,
      merchantRows
    )

    const { data: operatorRows } = await operatorUser.client
      .from("platform_alerts")
      .select("id")
      .eq("id", open?.id ?? "")

    check(
      "an operator reads the ledger",
      (operatorRows ?? []).length === 1,
      operatorRows
    )
  } finally {
    await admin.from("platform_alerts").delete().eq("component", COMPONENT)

    if (operatorId) {
      await admin.from("platform_admins").delete().eq("user_id", operatorId)
    }

    for (const userId of [merchantId, operatorId]) {
      if (userId) {
        await admin.auth.admin.deleteUser(userId)
      }
    }
  }

  console.log()
  finish("alert")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
