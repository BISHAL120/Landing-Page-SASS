import Link from "next/link"

import { BrandLogo } from "@/components/brand"
import { PlanManager } from "@/components/billing/plan-manager"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { listPublicPlans } from "@/lib/plans/public"
import { createClient } from "@/lib/supabase/server"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { formatDate, isPast } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

/**
 * A workspace's billing, deliberately outside the dashboard shell.
 *
 * Requirement 9.3 keeps billing reachable while a lapsed plan closes the rest of
 * the dashboard — and the dashboard layout is exactly what renders the blocked
 * screen, so a billing page underneath it would be blocked too. Standing on its
 * own, this route renders while everything else is shut, which is what makes the
 * blocked screen's "check your billing" link honest.
 *
 * It is also where a plan is changed. `change_workspace_plan` decides what the
 * change does — an upgrade now, a downgrade at the period end — and the invoice
 * it opens is payable here through the selected gateway. The page itself decides
 * nothing: it renders the state the database reports.
 *
 * A payment returning from a gateway is never taken at its word. `?payment=return`
 * shows a confirmation, and the page re-reads the invoice, because the callback
 * may not have arrived yet and a query parameter is not evidence.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>
}) => {
  const { workspaceSlug } = await params
  const { workspace, user } = await requireWorkspaceBySlug(
    workspaceSlug,
    "billing.manage"
  )

  const supabase = await createClient()

  const [summaryResult, invoicesResult, subscriptionResult, plans] =
    await Promise.all([
      supabase.rpc("subscription_billing_summary", {
        target_workspace_id: workspace.id,
      }),
      supabase.rpc("workspace_invoices", { target_workspace_id: workspace.id }),
      supabase
        .from("subscriptions")
        .select("scheduled_change_at, plan_versions(plans(key))")
        .eq("workspace_id", workspace.id)
        .maybeSingle(),
      listPublicPlans(),
    ])

  // The embedded shapes are single rows, but PostgREST types a to-one join as an
  // array in some cases, so both are handled rather than assumed.
  const embeddedVersion = Array.isArray(subscriptionResult.data?.plan_versions)
    ? subscriptionResult.data?.plan_versions[0]
    : subscriptionResult.data?.plan_versions

  const embeddedPlan = Array.isArray(embeddedVersion?.plans)
    ? embeddedVersion?.plans[0]
    : embeddedVersion?.plans

  const currentPlanKey = embeddedPlan?.key ?? null
  const scheduledAt = subscriptionResult.data?.scheduled_change_at ?? null

  // An unreadable billing read is UNKNOWN, never a negative answer: showing
  // "No subscription is recorded" for a failed query would state as fact
  // something we do not know.
  if (summaryResult.error || invoicesResult.error) {
    console.error(
      "[billing] could not read the billing summary:",
      summaryResult.error?.message ?? invoicesResult.error?.message
    )

    return (
      <div className="min-h-svh bg-[#0a0a0a] text-white">
        <main className="mx-auto flex max-w-[900px] flex-col gap-6 px-5 py-16 lg:px-8">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Billing
          </h1>
          <div className="rounded-xl border border-red-500/30 bg-red-500/[0.06] px-4 py-3 text-sm text-red-200">
            We couldn&apos;t load your billing just now. Nothing has changed —
            try again in a moment, or{" "}
            <Link href="/support" className="underline">
              contact support
            </Link>
            .
          </div>
        </main>
      </div>
    )
  }

  const summary = summaryResult.data?.[0] ?? null
  const invoices = invoicesResult.data ?? []
  const lapsed = isPast(summary?.current_period_end ?? null)

  return (
    <div className="min-h-svh bg-[#0a0a0a] text-white">
      <header className="sticky top-0 z-30 h-[var(--dashboard-header)] border-b border-white/10 bg-[#0a0a0a]/90 backdrop-blur">
        <div className="mx-auto flex h-full max-w-[900px] items-center justify-between px-5 lg:px-8">
          <div className="flex min-w-0 items-center gap-5">
            <Link
              href="/dashboard"
              aria-label="Bikry home"
              className="shrink-0 opacity-90 transition-opacity hover:opacity-100"
            >
              <BrandLogo height={28} />
            </Link>
            <span className="truncate text-sm text-white/50">
              {workspace.name} · Billing
            </span>
          </div>

          <span className="hidden truncate text-xs text-white/40 md:inline">
            {user.email}
          </span>
        </div>
      </header>

      <main className="mx-auto flex max-w-[900px] flex-col gap-8 px-5 py-8 lg:px-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="font-heading text-2xl font-semibold tracking-tight">
              Billing
            </h1>
            <p className="mt-1 text-sm text-white/50">
              {summary?.plan_name ?? "No plan"} ·{" "}
              {summary?.billing_interval.toLowerCase() ?? "monthly"}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {summary && (
              <Badge
                variant="outline"
                className={cn(
                  "border-white/15",
                  summary.status === "ACTIVE"
                    ? "text-emerald-400"
                    : "text-amber-300"
                )}
              >
                {summary.status}
              </Badge>
            )}
            <Button
              asChild
              variant="outline"
              className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
            >
              <Link href={`/dashboard/${workspace.slug}`}>
                Back to dashboard
              </Link>
            </Button>
          </div>
        </div>

        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
            Current period
          </h2>

          <div className="rounded-xl border border-white/10 bg-[#121212] px-4 py-3 text-sm text-white/75">
            {summary ? (
              <>
                {lapsed ? "Ended" : "Renews"}{" "}
                {formatDate(summary.current_period_end)}
                {summary.cancels_at && (
                  <span className="text-amber-300/80">
                    {" "}
                    · set to cancel at the end of this period
                  </span>
                )}
              </>
            ) : (
              "No subscription is recorded for this workspace."
            )}
          </div>
        </section>

        <PlanManager
          workspaceSlug={workspace.slug}
          plans={plans}
          currentPlanKey={currentPlanKey}
          interval={summary?.billing_interval === "YEARLY" ? "YEARLY" : "MONTHLY"}
          scheduledAt={scheduledAt}
          invoice={
            summary?.next_invoice_id && summary.next_amount_minor !== null
              ? {
                  id: summary.next_invoice_id,
                  amountMinor: summary.next_amount_minor,
                  currency: summary.next_currency ?? "BDT",
                }
              : null
          }
        />

        {/* The amount due, and the way to pay it, live with the plan cards
            above: paying an invoice and changing plan are the same decision, and
            two "pay" buttons on one page invite a merchant to wonder which one
            is real. This block used to send them to support, because there was
            no way to collect. */}

        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
            Invoices
          </h2>

          {invoices.length === 0 ? (
            <p className="text-xs text-white/40">
              No invoices yet. One is issued for each renewal period.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
              {invoices.map((invoice) => (
                <li
                  key={invoice.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="font-mono text-xs text-white/80">
                      {invoice.number}
                    </p>
                    <p className="mt-0.5 text-xs text-white/40">
                      {formatDate(invoice.period_start)} –{" "}
                      {formatDate(invoice.period_end)}
                      {invoice.paid_at
                        ? ` · paid ${formatDate(invoice.paid_at)}`
                        : invoice.due_at
                          ? ` · due ${formatDate(invoice.due_at)}`
                          : ""}
                    </p>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-sm text-white/80">
                      {formatPrice(invoice.total_minor, invoice.currency)}
                    </span>
                    <Badge
                      variant="outline"
                      className={cn(
                        "border-white/15",
                        invoice.status === "PAID"
                          ? "text-emerald-400"
                          : invoice.status === "VOID"
                            ? "text-white/40"
                            : "text-amber-300"
                      )}
                    >
                      {invoice.status}
                    </Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="text-xs text-white/40">
          Payments are collected by the gateway above. If a card is not an option
          for you,{" "}
          <Link
            href="/support"
            className="text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            contact support
          </Link>{" "}
          and we will record a bank transfer against the same invoice.
        </p>
      </main>
    </div>
  )
}

export default Page
