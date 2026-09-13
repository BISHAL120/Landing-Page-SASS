import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { LockIcon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"

/**
 * What a merchant sees when their plan has lapsed.
 *
 * Rendered in place of the dashboard rather than redirected to, so there is no
 * loop to guard against and the URL they were on still works once they are back.
 *
 * Requirement 9.3 asks that a suspended workspace keeps access to billing and
 * support while everything else closes. Billing lives at `/billing/[slug]`,
 * outside this shell, which is what lets that link work while this screen is the
 * one being rendered.
 *
 * The storefront is deliberately not mentioned as a casualty: public stores stay
 * live while a merchant cannot get in, which is the whole reason this reads the
 * subscription rather than suspending the workspace.
 */
export function SubscriptionBlocked({
  workspaceName,
  workspaceSlug,
  planName,
  canManageBilling,
}: {
  workspaceName: string
  workspaceSlug: string
  planName: string | null
  /** Only an OWNER holds billing.manage; others would bounce back off /billing. */
  canManageBilling: boolean
}) {
  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-6 px-5 py-16 lg:px-8">
      <span className="flex size-12 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10">
        <HugeiconsIcon icon={LockIcon} className="size-6 text-amber-400" />
      </span>

      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
          This workspace needs attention
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-white/55">
          {planName
            ? `The ${planName} plan for ${workspaceName} is no longer active.`
            : `The plan for ${workspaceName} is no longer active.`}{" "}
          Your storefronts are still online and any orders already placed are
          safe - this only affects your access to the dashboard.
        </p>
      </div>

      <div className="rounded-xl border border-white/10 bg-[#121212] px-4 py-3">
        <p className="text-sm text-white/50">What to do</p>
        <p className="mt-1 text-sm text-white/75">
          {canManageBilling
            ? "Check your billing for the amount due, then get in touch and we will record the payment and reactivate the workspace. Online card payment is not enabled yet, so support handles it for now."
            : "Ask the workspace owner to check the billing and settle it, or contact support. Online card payment is not enabled yet."}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {canManageBilling && (
          <Button
            asChild
            className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A]"
          >
            <Link href={`/billing/${workspaceSlug}`}>Check your billing</Link>
          </Button>
        )}

        <Button
          asChild
          variant={canManageBilling ? "outline" : "default"}
          className={
            canManageBilling
              ? "h-10 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
              : "h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A]"
          }
        >
          <Link href="/support">Contact support</Link>
        </Button>
      </div>

      <p className="text-xs text-white/35">
        Signing out is always available, from the header above.
      </p>
    </main>
  )
}
