"use client"

import { useState } from "react"

import { Button } from "@/components/ui/button"

/**
 * The two buttons on the simulated hosted payment page.
 *
 * A real provider's page decides the outcome itself and calls the merchant's
 * webhook server-to-server. Here the shopper's click is that decision, which is
 * why this is the one place in the codebase where a browser can cause an order
 * to be paid - and it is only reachable in development, because the test gateway
 * is not registered in production.
 *
 * The response carries the address to continue to, so the destination comes from
 * our own stored attempt rather than from anything this component says.
 */
export function TestGatewayButtons({
  reference,
  confirmPath = "/api/v1/public/payments/test/confirm",
}: {
  reference: string
  /** Which callback settles this payment. Store checkout by default. */
  confirmPath?: string
}) {
  const [busy, setBusy] = useState<"SUCCEEDED" | "FAILED" | null>(null)
  const [error, setError] = useState<string | null>(null)

  const confirm = async (outcome: "SUCCEEDED" | "FAILED") => {
    setBusy(outcome)
    setError(null)

    try {
      const response = await fetch(confirmPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference, outcome }),
      })

      const payload = (await response.json()) as {
        message?: string
        returnUrl?: string | null
      }

      if (!response.ok || !payload.returnUrl) {
        setError(payload.message ?? "The payment could not be completed.")
        setBusy(null)
        return
      }

      // Not `router.push`: the return URL is on the merchant's hostname, and a
      // client-side transition has no business crossing origins.
      window.location.assign(payload.returnUrl)
    } catch {
      setError("Could not reach the payment service.")
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Button
        type="button"
        onClick={() => confirm("SUCCEEDED")}
        disabled={busy !== null}
        className="h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
      >
        {busy === "SUCCEEDED" ? "Paying…" : "Pay now"}
      </Button>

      <Button
        type="button"
        variant="outline"
        onClick={() => confirm("FAILED")}
        disabled={busy !== null}
        className="h-11 w-full rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white disabled:opacity-60"
      >
        {busy === "FAILED" ? "Declining…" : "Simulate a declined payment"}
      </Button>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
    </div>
  )
}
