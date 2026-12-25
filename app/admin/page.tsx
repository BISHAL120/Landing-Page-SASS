import Link from "next/link"

import { getAdminOverview } from "@/lib/admin/queries"
import { formatNumber } from "@/lib/format"

const Page = async () => {
  const overview = await getAdminOverview()

  const cards = [
    { label: "Workspaces", value: formatNumber(overview.workspaces) },
    { label: "Stores", value: formatNumber(overview.stores) },
    { label: "Orders, last 30 days", value: formatNumber(overview.ordersThisMonth) },
    {
      label: "Orders withheld",
      value: formatNumber(overview.withheldOrders),
      hint: "Past a plan's monthly limit, on the current period",
    },
  ]

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Platform overview
        </h1>
        <p className="mt-1 text-sm text-white/50">
          Everything across every workspace.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <div
            key={card.label}
            className="rounded-xl border border-white/10 bg-[#121212] p-4"
          >
            <p className="text-sm text-white/50">{card.label}</p>
            <p className="mt-2 text-2xl font-semibold text-white">{card.value}</p>
            {card.hint && <p className="mt-1.5 text-xs text-white/55">{card.hint}</p>}
          </div>
        ))}
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/55 uppercase">
          Workspaces per plan
        </h2>

        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {overview.subscriptionsByPlan.map((row) => (
            <li
              key={row.planKey}
              className="flex items-center justify-between px-4 py-3"
            >
              <span className="text-sm text-white/80">{row.planName}</span>
              <span className="text-sm text-white/60">
                {formatNumber(row.workspaces)}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-wrap gap-3">
        {[
          {
            href: "/admin/workspaces",
            label: "Find a workspace",
            hint: "Suspend, reactivate, grant a feature",
          },
          {
            href: "/admin/stores",
            label: "Find a store",
            hint: "Subdomain, publication, suspension",
          },
          {
            href: "/admin/users",
            label: "Find an account",
            hint: "Suspend or reactivate access",
          },
          {
            href: "/admin/jobs",
            label: "Check the jobs",
            hint: "Stuck side effects and retries",
          },
          {
            href: "/admin/audit",
            label: "Read the audit log",
            hint: "Everything operators have done",
          },
        ].map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-[#121212] px-4 py-3 transition-colors hover:border-[#FF5C00]/40 hover:bg-white/[0.03]"
          >
            <span className="text-sm font-medium text-white">{link.label}</span>
            <span className="text-xs text-white/55">{link.hint}</span>
          </Link>
        ))}
      </section>
    </div>
  )
}

export default Page
