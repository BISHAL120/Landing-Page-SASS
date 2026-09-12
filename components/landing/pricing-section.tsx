"use client"

import * as React from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ChartLineIcon,
  CheckmarkCircle01Icon,
  CrownIcon,
  GiftCardIcon,
} from "@hugeicons/core-free-icons"

import { formatPrice } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

type BillingPeriod = "monthly" | "yearly"

/**
 * Plans come from the database.
 *
 * This component used to carry its own copy of them, which had drifted: it
 * advertised $79 for Premium while the database said $99, and claimed basic
 * analytics on Free, which the entitlement matrix has always denied. Prices and
 * inclusions are now whatever the operator panel says, and only the marketing
 * furniture - the taglines, the "most popular" flag - stays here.
 */
/** Presentation, keyed by the plan's own key so a rename does not lose it. */
const PLAN_ICONS: Record<string, typeof GiftCardIcon> = {
  FREE: GiftCardIcon,
  STANDARD: ChartLineIcon,
  PREMIUM: CrownIcon,
}

const PLAN_CTAS: Record<string, string> = {
  FREE: "Get Started Free",
  STANDARD: "Start Free Trial",
  PREMIUM: "Choose Premium",
}

/** The plan shown in the middle on a wide screen. */
const HIGHLIGHTED_PLAN = "STANDARD"

export interface Plan {
  key: string
  name: string
  description: string
  /** Minor units. */
  monthlyMinor: number
  yearlyMinor: number | null
  highlights: string[]
}

function BackgroundGlow() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 1600 600"
      preserveAspectRatio="none"
      className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[340px] w-screen -translate-x-1/2 -translate-y-1/2 sm:h-[400px] lg:h-[500px]"
    >
      <defs>
        <linearGradient id="pricing-glow" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffae00" stopOpacity="0" />
          <stop offset="35%" stopColor="#ffae00" stopOpacity="0.4" />
          <stop offset="50%" stopColor="#ffc24d" stopOpacity="1" />
          <stop offset="65%" stopColor="#ffae00" stopOpacity="0.4" />
          <stop offset="100%" stopColor="#ffae00" stopOpacity="0" />
        </linearGradient>
        <filter id="pricing-glow-blur" x="-10%" y="-300%" width="120%" height="700%">
          <feGaussianBlur stdDeviation="12" result="blur" />
        </filter>
      </defs>
      {[
        "M-50 140 C 400 80, 700 220, 1100 170 C 1350 140, 1500 190, 1650 180",
        "M-50 330 C 400 270, 700 410, 1100 360 C 1350 330, 1500 380, 1650 370",
      ].map((d) => (
        <g key={d}>
          <path
            d={d}
            stroke="url(#pricing-glow)"
            strokeWidth="22"
            fill="none"
            strokeLinecap="round"
            filter="url(#pricing-glow-blur)"
            opacity="0.6"
          />
          <path
            d={d}
            stroke="url(#pricing-glow)"
            strokeWidth="1.5"
            fill="none"
            strokeLinecap="round"
            opacity="0.8"
          />
        </g>
      ))}
    </svg>
  )
}

function BillingToggle({
  period,
  onChange,
}: {
  period: BillingPeriod
  onChange: (period: BillingPeriod) => void
}) {
  return (
    <div
      role="group"
      aria-label="Billing period"
      className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-[#1a1a1a] p-1"
    >
      {(["monthly", "yearly"] as const).map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          className={cn(
            "rounded-full px-5 py-2 text-sm font-semibold transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]",
            period === option
              ? "bg-[#FF5C00] text-white shadow-[0_0_16px_rgba(255,92,0,0.35)]"
              : "text-white/60 hover:text-white",
          )}
        >
          {option === "monthly" ? "Monthly" : "Yearly"}
        </button>
      ))}
    </div>
  )
}

function PricingCard({ plan, period }: { plan: Plan; period: BillingPeriod }) {
  // A plan with no yearly price is shown monthly whatever the toggle says,
  // rather than displaying a yearly figure nobody set.
  const amountMinor =
    period === "yearly" && plan.yearlyMinor !== null
      ? plan.yearlyMinor
      : plan.monthlyMinor

  const Icon = PLAN_ICONS[plan.key] ?? GiftCardIcon
  const highlighted = plan.key === HIGHLIGHTED_PLAN

  return (
    <div
      className={cn(
        "group relative h-full rounded-2xl transition-colors duration-300",
        highlighted
          ? "border-2 border-[#FF5C00] bg-gradient-to-b from-[#FF5C00]/15 via-[#121212] to-[#121212] shadow-[0_0_40px_rgba(255,92,0,0.2)]"
          : "border border-white/10 bg-[#121212] hover:border-[#FF5C00]/40",
      )}
    >
      <div className="flex h-full flex-col p-6 sm:p-7">
        {/* Icon + name + badge on the same row */}
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-[#FF5C00]/15 text-[#FF5C00]">
            <HugeiconsIcon icon={Icon} className="size-5" strokeWidth={2} />
          </span>
          <h3 className="text-lg font-semibold tracking-tight text-white">{plan.name}</h3>
          {highlighted ? (
            <span className="ml-auto rounded-full bg-[#FF5C00] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
              Most Popular
            </span>
          ) : null}
        </div>

        {/* Price */}
        <div className="mt-5 flex items-baseline gap-1.5">
          <span className="text-4xl font-bold tracking-tight text-white sm:text-5xl">
            {formatPrice(amountMinor, "USD").replace(/\.00$/, "")}
          </span>
          <span className="text-sm text-white/50">
            {period === "yearly" && plan.yearlyMinor !== null ? "/ year" : "/ month"}
          </span>
        </div>
        <p className="mt-1 text-sm text-white/60">{plan.description}</p>

        {/* Features */}
        <ul className="mt-6 space-y-3">
          {plan.highlights.map((feature) => (
            <li key={feature} className="flex items-start gap-2.5 text-sm text-white/80">
              <HugeiconsIcon
                icon={CheckmarkCircle01Icon}
                className="mt-0.5 size-4 shrink-0 text-[#FF5C00]"
                strokeWidth={2}
              />
              {feature}
            </li>
          ))}
        </ul>

        {/* CTA — every plan starts with creating an account. Plan selection and
            payment belong to the billing phase, so none deep-link to a plan yet. */}
        <Link
          href="/signup"
          className={cn(
            "mt-8 inline-flex w-full items-center justify-center rounded-lg px-5 py-3 text-sm font-semibold transition-all",
            highlighted
              ? "bg-[#FF5C00] text-white hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
              : "bg-white/5 text-white hover:bg-white/10",
          )}
        >
          {PLAN_CTAS[plan.key] ?? "Choose plan"}
        </Link>
      </div>
    </div>
  )
}

export function PricingSection({ plans }: { plans: Plan[] }) {
  const [period, setPeriod] = React.useState<BillingPeriod>("monthly")

  // Ordered for the layout rather than the database: the recommended plan sits
  // in the middle on a wide screen. Whatever order the catalogue has, the
  // highlighted plan goes second and the rest keep their sort order around it.
  const ordered = [
    ...plans.filter((plan) => plan.key !== HIGHLIGHTED_PLAN),
    ...plans.filter((plan) => plan.key === HIGHLIGHTED_PLAN),
  ]

  const hasYearly = plans.some((plan) => plan.yearlyMinor !== null)

  if (plans.length === 0) {
    return null
  }

  return (
    <section
      id="pricing"
      aria-labelledby="pricing-heading"
      className="relative isolate bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-24"
    >
      <h2 id="pricing-heading" className="sr-only">
        Simple, transparent pricing
      </h2>
      <BackgroundGlow />

      <div className="relative mx-auto max-w-[1200px]">
        {/* Intro */}
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#FF5C00]">
            Pricing
          </p>
          <h2 className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl">
            Simple, Transparent Pricing
          </h2>
          <p className="mt-4 text-base text-pretty text-white/60 sm:text-lg">
            Start free. Upgrade when your store grows.
          </p>
          {/* Only offered when a yearly price actually exists. A toggle that
              switches between two figures where one was invented is worse than
              no toggle. */}
          {hasYearly && (
            <div className="mt-7">
              <BillingToggle period={period} onChange={setPeriod} />
            </div>
          )}
        </div>

        {/* Cards. The highlighted plan comes first on a narrow screen and sits
            in the middle on a wide one. */}
        <div className="mt-12 grid grid-cols-1 gap-4 sm:mt-14 lg:grid-cols-3 lg:gap-5">
          {ordered.map((plan, index) => (
            <div
              key={plan.key}
              className={cn(
                plan.key === HIGHLIGHTED_PLAN && "order-first lg:order-none",
                plan.key === HIGHLIGHTED_PLAN && index === ordered.length - 1 && "lg:col-start-2"
              )}
            >
              <PricingCard plan={plan} period={period} />
            </div>
          ))}
        </div>

        {/* Footnote */}
        <p className="mt-8 text-center text-xs text-white/40">
          All plans include a 14-day free trial. No credit card required.
        </p>
      </div>
    </section>
  )
}
