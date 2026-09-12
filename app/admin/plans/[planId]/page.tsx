import Link from "next/link"
import { notFound } from "next/navigation"

import { PlanEditor } from "@/components/admin/plan-editor"
import { listFeatures, listPlans } from "@/lib/admin/queries"

const Page = async ({ params }: { params: Promise<{ planId: string }> }) => {
  const { planId } = await params

  const [plans, features] = await Promise.all([listPlans(), listFeatures()])
  const plan = plans.find((entry) => entry.id === planId)

  if (!plan) {
    notFound()
  }

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href="/admin/plans"
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          &larr; Back to plans
        </Link>

        <h1 className="mt-4 font-heading text-2xl font-semibold tracking-tight">
          {plan.name}
        </h1>
        <p className="mt-1 text-sm text-white/50">
          Currently version {plan.version ?? "—"} · {plan.subscribers} workspace(s)
        </p>
      </div>

      <PlanEditor plan={plan} features={features} />
    </div>
  )
}

export default Page
