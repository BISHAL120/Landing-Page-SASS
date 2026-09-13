import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { Badge } from "@/components/ui/badge"
import { listPlatformPayments } from "@/lib/admin/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { formatPrice } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

/**
 * The platform payment ledger.
 *
 * Platform billing and marketplace purchases are separated by context, which is
 * requirement 16.2's boundary: they may share machinery but they are different
 * money and must be readable on their own.
 */
const CONTEXTS = [
  { value: "", label: "All" },
  { value: "PLATFORM_BILLING", label: "Subscriptions" },
  { value: "MARKETPLACE", label: "Marketplace" },
] as const

const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ context?: string; offset?: string }>
}) => {
  const { context, offset } = await searchParams
  const active = CONTEXTS.some((entry) => entry.value === (context ?? ""))
    ? (context ?? "")
    : ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { payments, total } = await listPlatformPayments({
    context: active || undefined,
    offset: pageOffset,
  })

  const contextHref = (value: string) =>
    value
      ? `/admin/payments?context=${encodeURIComponent(value)}`
      : "/admin/payments"

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Payments
        </h1>
        <p className="mt-1 text-sm text-white/50">
          {total === 0
            ? "Nothing recorded."
            : `${formatNumber(total)} platform ${total === 1 ? "payment" : "payments"}, newest first.`}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {CONTEXTS.map((entry) => (
          <Link
            key={entry.value || "all"}
            href={contextHref(entry.value)}
            aria-current={active === entry.value ? "true" : undefined}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
              active === entry.value
                ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                : "border-white/10 text-white/50 hover:bg-white/5 hover:text-white"
            )}
          >
            {entry.label}
          </Link>
        ))}
      </div>

      {payments.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            No payments
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {active
              ? "Nothing recorded in this context."
              : "No platform payment has been recorded yet. Online collection arrives with a payment gateway."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {payments.map((payment) => (
            <li
              key={payment.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
            >
              <div className="min-w-0">
                <p className="truncate text-sm text-white/85">
                  {payment.workspaceName}
                </p>
                <p className="mt-0.5 truncate text-xs text-white/40">
                  {payment.context === "MARKETPLACE" ? "Marketplace" : "Subscription"}
                  {" · "}
                  <span className="font-mono">{payment.providerKey}</span>
                  {payment.providerReference && (
                    <>
                      {" · "}
                      <span className="font-mono text-white/55">
                        {payment.providerReference}
                      </span>
                    </>
                  )}
                  {payment.invoiceNumber && <> · {payment.invoiceNumber}</>}
                  {" · "}
                  {formatDate(payment.completedAt ?? payment.createdAt)}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-3">
                <span className="text-sm text-white/80">
                  {formatPrice(payment.amountMinor, payment.currency)}
                </span>
                <Badge
                  variant="outline"
                  className={cn(
                    "border-white/15",
                    payment.status === "SUCCEEDED"
                      ? "text-emerald-400"
                      : payment.status === "FAILED" ||
                          payment.status === "EXPIRED"
                        ? "text-red-300"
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

      <AdminPager
        base="/admin/payments"
        params={{ context: active || undefined }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
