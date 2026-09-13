"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import {
  cancelSubscription,
  issueInvoice,
  reactivateSubscription,
  recordManualPayment,
  type AdminResult,
} from "@/lib/admin/actions"
import type { AdminInvoice } from "@/lib/admin/queries"
import { formatPrice } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

/**
 * The operator's billing controls on one subscription.
 *
 * Four operations, each requiring a reason and each audited by the database
 * function it calls. The payment form is deliberately blunt about money: the
 * amount is entered in minor units, and the database rejects anything that does
 * not equal the invoice total, so a payment cannot quietly write off a
 * difference.
 */
export function BillingControls({
  subscriptionId,
  workspaceId,
  status,
  cancelsAt,
  isPaid,
  cancelled,
  openInvoices,
}: {
  subscriptionId: string
  workspaceId: string
  status: string
  cancelsAt: string | null
  /** Whether the plan costs money — a FREE plan has nothing to invoice. */
  isPaid: boolean
  /** Whether the subscription is already scheduled to cancel. */
  cancelled: boolean
  openInvoices: AdminInvoice[]
}) {
  const router = useRouter()
  const [selectedInvoiceId, setSelectedInvoiceId] = useState(
    openInvoices[0]?.id ?? ""
  )
  const [amount, setAmount] = useState(
    openInvoices[0] ? String(openInvoices[0].totalMinor) : ""
  )
  const [reference, setReference] = useState("")
  const [reason, setReason] = useState("")
  const [reactivateEnd, setReactivateEnd] = useState("")
  const [reactivateReason, setReactivateReason] = useState("")
  const [cancelReason, setCancelReason] = useState("")
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  // A refresh can drop the selected invoice — it was just paid — which would
  // otherwise leave a blank select and a permanently disabled button.
  const selectedInvoice =
    openInvoices.find((invoice) => invoice.id === selectedInvoiceId) ??
    openInvoices[0]
  const selectedInvoiceValue = selectedInvoice?.id ?? ""

  const run = (
    operation: () => Promise<AdminResult>,
    success: string,
    clear: () => void
  ) => {
    setError(null)
    setMessage(null)

    startTransition(async () => {
      try {
        const result = await operation()

        if (!result.ok) {
          setError(result.error)
          return
        }

        clear()
        setMessage(success)
        router.refresh()
      } catch {
        setError("Something went wrong. Try again.")
      }
    })
  }

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-4">
      {(message || error) && (
        <p
          role={error ? "alert" : "status"}
          className={cn(
            "rounded-lg border px-3 py-2 text-sm",
            error
              ? "border-red-500/30 bg-red-500/[0.06] text-red-200"
              : "border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-200"
          )}
        >
          {error ?? message}
        </p>
      )}

      {/* Offline payment ---------------------------------------------------- */}
      {openInvoices.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div>
            <h3 className="text-sm font-medium text-white">
              Record an offline payment
            </h3>
            <p className="mt-1 text-xs text-white/45">
              For money received out of band. The amount must equal the invoice
              total exactly.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40" htmlFor="billing-invoice">
                Invoice
              </label>
              <select
                id="billing-invoice"
                value={selectedInvoiceValue}
                onChange={(event) => {
                  const next = event.target.value
                  setSelectedInvoiceId(next)
                  const invoice = openInvoices.find((row) => row.id === next)
                  setAmount(invoice ? String(invoice.totalMinor) : "")
                }}
                className="h-9 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
              >
                {openInvoices.map((invoice) => (
                  <option key={invoice.id} value={invoice.id}>
                    {invoice.number} ·{" "}
                    {formatPrice(invoice.totalMinor, invoice.currency)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40" htmlFor="billing-amount">
                Amount (minor units)
              </label>
              <input
                id="billing-amount"
                value={amount}
                onChange={(event) =>
                  // Digits only: `Number.parseInt` on "2900.75" or "1234abc"
                  // would silently send a different amount than was typed.
                  setAmount(event.target.value.replace(/[^\d]/g, ""))
                }
                inputMode="numeric"
                className="h-9 w-32 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40" htmlFor="billing-reference">
                Reference
              </label>
              <input
                id="billing-reference"
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                placeholder="Bank / provider reference"
                className="h-9 w-48 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40" htmlFor="billing-reason">
                Reason
              </label>
              <input
                id="billing-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Verified by bank"
                className="h-9 w-48 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
              />
            </div>

            <Button
              type="button"
              disabled={
                isPending ||
                !selectedInvoice ||
                !/^\d+$/.test(amount) ||
                reference.trim().length === 0 ||
                reason.trim().length === 0
              }
              onClick={() =>
                run(
                  () =>
                    recordManualPayment({
                      subscriptionId,
                      invoiceId: selectedInvoiceValue,
                      amountMinor: Number(amount),
                      reference,
                      reason,
                    }),
                  "Payment recorded.",
                  () => {
                    setReference("")
                    setReason("")
                  }
                )
              }
              className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
            >
              Record payment
            </Button>
          </div>
        </div>
      ) : isPaid && !cancelled ? (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-white/45">
            No open invoice. Issue the next renewal invoice to take a payment.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40" htmlFor="issue-reason">
                Reason
              </label>
              <input
                id="issue-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Taking payment by hand"
                className="h-9 w-56 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={isPending || reason.trim().length === 0}
              onClick={() =>
                run(
                  () => issueInvoice({ subscriptionId, workspaceId, reason }),
                  "Invoice issued.",
                  () => setReason("")
                )
              }
              className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
            >
              Issue next invoice
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-white/45">
          {cancelled
            ? "This subscription is set to cancel, so nothing is invoiced."
            : "No open invoice, and this plan is free — there is nothing to pay."}
        </p>
      )}

      <div className="h-px bg-white/[0.06]" />

      {/* Lapse and restore -------------------------------------------------- */}
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-white/40" htmlFor="reactivate-end">
            Access runs to
          </label>
          <input
            id="reactivate-end"
            type="date"
            value={reactivateEnd}
            onChange={(event) => setReactivateEnd(event.target.value)}
            className="h-9 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-white/40" htmlFor="reactivate-reason">
            Reason
          </label>
          <input
            id="reactivate-reason"
            value={reactivateReason}
            onChange={(event) => setReactivateReason(event.target.value)}
            placeholder="Payment received"
            className="h-9 w-56 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
          />
        </div>

        <Button
          type="button"
          disabled={
            isPending ||
            reactivateEnd.length === 0 ||
            reactivateReason.trim().length === 0
          }
          onClick={() =>
            run(
              () =>
                reactivateSubscription({
                  subscriptionId,
                  workspaceId,
                  periodEnd: reactivateEnd,
                  reason: reactivateReason,
                }),
              "Subscription reactivated.",
              () => {
                setReactivateEnd("")
                setReactivateReason("")
              }
            )
          }
          className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
        >
          Reactivate until
        </Button>
      </div>

      {!cancelsAt && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-white/40" htmlFor="cancel-reason">
              Reason to cancel
            </label>
            <input
              id="cancel-reason"
              value={cancelReason}
              onChange={(event) => setCancelReason(event.target.value)}
              placeholder="Not renewing"
              aria-describedby="billing-cancel-hint"
              className="h-9 w-56 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
            />
          </div>

          <Button
            type="button"
            variant="outline"
            disabled={isPending || cancelReason.trim().length === 0}
            onClick={() =>
              run(
                () =>
                  cancelSubscription({
                    subscriptionId,
                    workspaceId,
                    reason: cancelReason,
                  }),
                "Subscription scheduled to cancel.",
                () => setCancelReason("")
              )
            }
            className="h-9 rounded-lg border-amber-500/40 bg-transparent text-sm text-amber-200 hover:bg-amber-500/10 disabled:opacity-50"
          >
            Cancel at period end
          </Button>
        </div>
      )}

      <p id="billing-cancel-hint" className="text-xs text-white/35">
        {cancelsAt
          ? `Scheduled to cancel on ${cancelsAt.slice(0, 10)}; access continues until then.`
          : "Cancelling is scheduled: access continues to the end of the paid period."}{" "}
        Status is currently {status}.
      </p>
    </div>
  )
}
