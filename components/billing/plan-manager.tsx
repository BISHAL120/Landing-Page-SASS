"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import { CheckmarkCircle02Icon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import { changePlan, payOpenInvoice } from "@/lib/billing/actions"
import { formatDate } from "@/lib/format"
import type { PublicPlan } from "@/lib/plans/public"
import { formatPrice } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

/**
 * Changing plan, from the merchant's own billing page.
 *
 * The database is the authority for what happens — an upgrade applies at once,
 * a downgrade waits for the period already paid for — so this renders the
 * outcome it was told rather than guessing at it, and says when a scheduled
 * change will land instead of looking like nothing happened.
 */
export function PlanManager({
  workspaceSlug,
  plans,
  currentPlanKey,
  interval,
  scheduledAt,
  invoice,
}: {
  workspaceSlug: string
  plans: PublicPlan[]
  currentPlanKey: string | null
  interval: "MONTHLY" | "YEARLY"
  /** When a downgrade is due to take effect, if one is pending. */
  scheduledAt: string | null
  /** The open invoice, when there is something to pay. */
  invoice: { id: string; amountMinor: number; currency: string } | null
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [busyPlan, setBusyPlan] = useState<string | null>(null)
  const [paying, setPaying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const current = plans.find((plan) => plan.key === currentPlanKey)

  const amountFor = (plan: PublicPlan) =>
    interval === "YEARLY" && plan.yearlyMinor !== null
      ? plan.yearlyMinor
      : plan.monthlyMinor

  const change = (plan: PublicPlan) => {
    setError(null)
    setMessage(null)
    setBusyPlan(plan.key)

    startTransition(async () => {
      const result = await changePlan({
        workspaceSlug,
        planKey: plan.key,
        interval,
      })

      setBusyPlan(null)

      if (!result.ok) {
        setError(result.error)
        return
      }

      setMessage(
        result.data.outcome === "SCHEDULED"
          ? `Your plan changes to ${plan.name} on ${formatDate(result.data.effectiveAt)}. Nothing changes before then.`
          : `${plan.name} is active now.`
      )

      router.refresh()
    })
  }

  const pay = () => {
    if (!invoice) return

    setError(null)
    setMessage(null)
    setPaying(true)

    startTransition(async () => {
      const result = await payOpenInvoice({
        workspaceSlug,
        invoiceId: invoice.id,
      })

      if (!result.ok) {
        setPaying(false)
        setError(result.error)
        return
      }

      // A full navigation, not `router.push`: the gateway is on another origin.
      window.location.assign(result.data.redirectUrl)
    })
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
        Plan
      </h2>

      {scheduledAt && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3 text-sm text-amber-200/90">
          A plan change is scheduled for {formatDate(scheduledAt)}. You keep this
          plan, and everything it includes, until then.
        </p>
      )}

      {invoice && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3">
          <p className="text-sm text-white/85">
            {formatPrice(invoice.amountMinor, invoice.currency)} due
          </p>
          <Button
            type="button"
            onClick={pay}
            disabled={isPending && paying}
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
          >
            {paying ? "Opening payment…" : "Pay now"}
          </Button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        {plans.map((plan) => {
          const isCurrent = plan.key === currentPlanKey
          const amountMinor = amountFor(plan)
          const cheaper =
            current !== undefined &&
            amountFor(current) > 0 &&
            amountFor(plan) < amountFor(current)

          return (
            <div
              key={plan.key}
              className={cn(
                "flex flex-col rounded-xl border px-4 py-3",
                isCurrent
                  ? "border-[#FF5C00] bg-[#FF5C00]/[0.07]"
                  : "border-white/10 bg-[#121212]"
              )}
            >
              <p className="flex items-center gap-2 text-sm font-medium text-white">
                {plan.name}
                {isCurrent && (
                  <HugeiconsIcon
                    icon={CheckmarkCircle02Icon}
                    className="size-4 text-[#FF5C00]"
                    strokeWidth={2}
                  />
                )}
              </p>

              <p className="mt-1 text-sm text-white/60">
                {amountMinor === 0
                  ? "Free"
                  : `${formatPrice(amountMinor, plan.currency).replace(/\.00$/, "")} / ${
                      interval === "YEARLY" && plan.yearlyMinor !== null
                        ? "year"
                        : "month"
                    }`}
              </p>

              <Button
                type="button"
                onClick={() => change(plan)}
                disabled={isCurrent || busyPlan !== null || isPending}
                variant={isCurrent ? "outline" : "default"}
                className={cn(
                  "mt-3 h-9 rounded-lg text-sm font-semibold",
                  isCurrent
                    ? "border-white/15 bg-transparent text-white/50"
                    : "bg-[#FF5C00] text-white hover:bg-[#FF6A1A]"
                )}
              >
                {isCurrent
                  ? "Current plan"
                  : busyPlan === plan.key
                    ? "Changing…"
                    : cheaper
                      ? `Switch at period end`
                      : `Upgrade to ${plan.name}`}
              </Button>
            </div>
          )
        })}
      </div>

      {message && (
        <p role="status" className="text-sm text-emerald-400">
          {message}
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}

      <p className="text-xs leading-relaxed text-white/35">
        A paid plan starts with a 14-day free trial. Upgrades take effect
        immediately; a move to a lower plan waits until the period you have paid
        for ends.
      </p>
    </section>
  )
}
