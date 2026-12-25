"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"

import { Button } from "@/components/ui/button"
import { formatDateTime } from "@/lib/format"
import { recoveryCallHref, recoveryWhatsAppHref } from "@/lib/offers/incomplete"
import { setIncompleteOrderStatus } from "@/lib/offers/actions"
import type { IncompleteOrder } from "@/lib/offers/types"
import { cn } from "@/lib/utils"

export function IncompleteOrdersList({
  workspaceSlug,
  orders,
}: {
  workspaceSlug: string
  orders: IncompleteOrder[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function update(order: IncompleteOrder, status: "NEW" | "RECOVERED") {
    startTransition(async () => {
      const result = await setIncompleteOrderStatus({
        workspaceSlug,
        incompleteOrderId: order.id,
        status,
      })

      if (!result.ok) {
        setError(result.error)
        return
      }

      setError(null)
      router.refresh()
    })
  }

  if (orders.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-white/15 px-6 py-12 text-center text-sm text-white/45">
        No incomplete checkouts captured yet. When a shopper enters their name
        and phone at checkout, they appear here for follow-up.
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {error && <p className="text-sm text-red-400">{error}</p>}

      <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
        {orders.map((order) => {
          const whatsappHref = recoveryWhatsAppHref({
            phone: order.phone,
            name: order.name,
            storeName: order.storeName,
            productTitle: order.productTitle,
          })

          return (
            <li
              key={order.id}
              className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-white">
                    {order.name}
                  </span>
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-wide uppercase",
                      order.status === "RECOVERED"
                        ? "border-emerald-500/40 text-emerald-300"
                        : "border-amber-500/40 text-amber-300"
                    )}
                  >
                    {order.status === "RECOVERED" ? "Recovered" : "New"}
                  </span>
                </p>
                <p className="mt-1 font-mono text-xs text-white/65">
                  {order.phone}
                </p>
                <p className="mt-1 text-xs text-white/45">
                  {order.storeName}
                  {order.productTitle
                    ? ` · ${order.productTitle}${order.variantName ? ` — ${order.variantName}` : ""} × ${order.quantity}`
                    : ""}
                  {" · "}
                  {formatDateTime(order.createdAt)}
                  {order.recoveredAt
                    ? ` · recovered ${formatDateTime(order.recoveredAt)}`
                    : ""}
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Link
                  href={recoveryCallHref(order.phone)}
                  className="inline-flex h-8 items-center rounded-lg border border-white/15 px-3 text-xs text-white/80 transition-colors hover:bg-white/5 hover:text-white"
                >
                  Call
                </Link>
                {whatsappHref && (
                  <a
                    href={whatsappHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center rounded-lg border border-emerald-500/30 px-3 text-xs text-emerald-300 transition-colors hover:bg-emerald-500/10"
                  >
                    WhatsApp
                  </a>
                )}
                {order.status === "NEW" ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    onClick={() => update(order, "RECOVERED")}
                    className="h-8 rounded-lg border-white/15 bg-transparent px-3 text-xs text-white/80 hover:bg-white/5 hover:text-white"
                  >
                    Mark recovered
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    onClick={() => update(order, "NEW")}
                    className="h-8 rounded-lg border-white/15 bg-transparent px-3 text-xs text-white/80 hover:bg-white/5 hover:text-white"
                  >
                    Reopen
                  </Button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
