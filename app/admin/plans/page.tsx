import Link from "next/link"

import { listPlans } from "@/lib/admin/queries"
import { formatNumber } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"

const Page = async () => {
  const plans = await listPlans()

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Plans
        </h1>
        <p className="mt-1 text-sm text-white/50">
          Prices, limits and the features each plan includes.
        </p>
      </div>

      <ul className="grid gap-4 xl:grid-cols-3">
        {plans.map((plan) => (
          <li
            key={plan.id}
            className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-white">
                  {plan.name}
                </p>
                <p className="mt-0.5 font-mono text-xs text-white/40">
                  {plan.key} · v{plan.version ?? "—"}
                </p>
              </div>
              <span className="shrink-0 text-sm text-white/60">
                {plan.prices.length === 0
                  ? "No price"
                  : formatPrice(
                      plan.prices[0].amountMinor,
                      plan.prices[0].currency
                    )}
              </span>
            </div>

            <p className="text-xs text-white/45">
              {plan.description ?? "No description."}
            </p>

            <p className="text-xs text-white/40">
              {formatNumber(plan.subscribers)}{" "}
              {plan.subscribers === 1 ? "workspace" : "workspaces"} ·{" "}
              {Object.keys(plan.entitlements).length} features
            </p>

            <Link
              href={`/admin/plans/${plan.id}`}
              className="mt-1 text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
            >
              Edit plan
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default Page
