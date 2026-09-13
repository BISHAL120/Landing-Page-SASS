import Link from "next/link"
import { notFound } from "next/navigation"

import { BillingControls } from "@/components/admin/billing-controls"
import { Badge } from "@/components/ui/badge"
import { getSubscriptionDetail } from "@/lib/admin/queries"
import { formatDate, isPast } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

/**
 * One subscription: its period, its invoices, and the money recorded against it.
 *
 * The offline payment path lives here because that is the only way a payment can
 * be taken until a gateway is chosen (open decisions 37.6/37.7). Every control
 * demands a reason and is audited.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ subscriptionId: string }>
}) => {
  const { subscriptionId } = await params

  const detail = await getSubscriptionDetail(subscriptionId)

  if (!detail) {
    notFound()
  }

  const { subscription, invoices, payments } = detail
  const openInvoices = invoices.filter((invoice) => invoice.status === "OPEN")

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Link
            href="/admin/subscriptions"
            className="text-xs text-white/40 transition-colors hover:text-white"
          >
            ← All subscriptions
          </Link>

          <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">
            {subscription.workspaceName}
          </h1>
          <p className="mt-1 text-xs text-white/40">
            {subscription.planName ?? "No plan"} ·{" "}
            {subscription.billingInterval.toLowerCase()} ·{" "}
            {isPast(subscription.currentPeriodEnd) ? "ended" : "renews"}{" "}
            {formatDate(subscription.currentPeriodEnd)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link href={`/admin/workspaces/${subscription.workspaceId}`}>
            <Badge className="border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]">
              Open workspace
            </Badge>
          </Link>
          <Badge
            variant="outline"
            className={cn(
              "border-white/15",
              subscription.status === "ACTIVE"
                ? "text-emerald-400"
                : subscription.status === "SUSPENDED"
                  ? "text-amber-300"
                  : "text-white/60"
            )}
          >
            {subscription.status}
          </Badge>
        </div>
      </div>

      <BillingControls
        subscriptionId={subscription.id}
        workspaceId={subscription.workspaceId}
        status={subscription.status}
        cancelsAt={subscription.cancelsAt}
        isPaid={subscription.isPaid}
        cancelled={subscription.cancelsAt !== null}
        openInvoices={openInvoices}
      />

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Invoices
        </h2>

        {invoices.length === 0 ? (
          <p className="text-xs text-white/40">
            No invoice has been issued. Use “Issue next invoice” above to create
            one for the coming period.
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
                    {formatDate(invoice.periodStart)} –{" "}
                    {formatDate(invoice.periodEnd)}
                    {invoice.paidAt
                      ? ` · paid ${formatDate(invoice.paidAt)}${invoice.paidReference ? ` (${invoice.paidReference})` : ""}`
                      : invoice.dueAt
                        ? ` · due ${formatDate(invoice.dueAt)}`
                        : ""}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-sm text-white/80">
                    {formatPrice(invoice.totalMinor, invoice.currency)}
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

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
            Payments
          </h2>
          <Link
            href="/admin/payments"
            className="text-xs font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            Full ledger
          </Link>
        </div>

        {payments.length === 0 ? (
          <p className="text-xs text-white/40">
            Nothing has been recorded against this subscription.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {payments.map((payment) => (
              <li
                key={payment.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="text-sm text-white/80">
                    {payment.providerKey} ·{" "}
                    <span className="font-mono text-xs text-white/50">
                      {payment.providerReference ?? "no reference"}
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs text-white/40">
                    {payment.invoiceNumber ?? "—"} ·{" "}
                    {formatDate(payment.completedAt ?? payment.createdAt)}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-sm text-white/80">
                    {formatPrice(payment.amountMinor, payment.currency)}
                  </span>
                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      payment.status === "SUCCEEDED"
                        ? "text-emerald-400"
                        : "text-amber-300"
                    )}
                  >
                    {payment.status}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

export default Page
