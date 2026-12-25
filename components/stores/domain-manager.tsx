"use client"

import { useState, useTransition } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  addCustomDomain,
  removeCustomDomain,
  setCanonicalDomain,
  verifyCustomDomain,
} from "@/lib/domains/actions"
import type { StoreDomain } from "@/lib/domains/queries"
import { cn } from "@/lib/utils"

/**
 * A store's web addresses.
 *
 * The platform subdomain is permanent and always canonical until a custom
 * domain takes over. A custom domain is added, proved with DNS records, and only
 * then can it become the address shoppers are sent to.
 */
export function DomainManager({
  workspaceSlug,
  storeId,
  domains,
  canAddDomains,
}: {
  workspaceSlug: string
  storeId: string
  domains: StoreDomain[]
  /** False when the plan does not include custom domains. */
  canAddDomains: boolean
}) {
  const [hostname, setHostname] = useState("")
  const [reason, setReason] = useState("")
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  function run(
    work: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>,
    success: string
  ) {
    startTransition(async () => {
      const result = await work()

      if (!result.ok) {
        setMessage({ ok: false, text: result.error })
        return
      }

      // Verification "succeeds" as an action even when DNS does not check
      // out; the outcome lives in the data. Showing the success text then
      // would tell the merchant their domain is live when it is not.
      const data = result.data as
        | { verified?: boolean; detail?: string }
        | null
        | undefined

      if (data && typeof data.verified === "boolean") {
        setMessage({
          ok: data.verified,
          text: data.verified ? success : (data.detail ?? "Verification failed."),
        })
        return
      }

      setMessage({ ok: true, text: success })
    })
  }

  return (
    <div className="flex flex-col gap-6">
      {canAddDomains ? (
        <div className="grid max-w-lg gap-2">
          <Label htmlFor="custom-hostname">Add a domain</Label>
          <div className="flex items-center gap-2">
            <Input
              id="custom-hostname"
              placeholder="shop.example.com"
              value={hostname}
              onChange={(event) => setHostname(event.target.value)}
            />
            <Button
              disabled={pending || hostname.trim().length === 0}
              onClick={() =>
                run(
                  () => addCustomDomain({ workspaceSlug, storeId, hostname }),
                  "Domain added. Publish the DNS records below, then verify."
                )
              }
              className="h-10 shrink-0 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white hover:bg-[#FF6A1A] disabled:opacity-60"
            >
              Add
            </Button>
          </div>
          <p className="text-xs text-white/40">
            Enter a domain you control. You will be asked to prove ownership with
            DNS before it goes live.
          </p>
        </div>
      ) : (
        <div className="max-w-lg rounded-xl border border-dashed border-white/15 p-5">
          <p className="text-sm text-white/60">
            Custom domains are not included in your current plan. You can add one
            by upgrading from the billing page.
          </p>
        </div>
      )}

      {message && (
        <p className={message.ok ? "text-sm text-emerald-400" : "text-sm text-red-400"}>
          {message.text}
        </p>
      )}

      <ul className="flex flex-col gap-3">
        {domains.map((domain) => (
          <li
            key={domain.id}
            className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-mono text-sm text-white/85">
                  {domain.hostname}
                </p>
                <p className="mt-0.5 text-xs text-white/40">
                  {domain.type === "SUBDOMAIN" ? "Platform subdomain" : "Custom domain"}
                  {domain.isCanonical && " · canonical"}
                  {domain.type === "CUSTOM" && ` · certificate ${domain.certificateStatus.toLowerCase()}`}
                </p>
              </div>

              <span
                className={cn(
                  "shrink-0 text-xs font-medium",
                  domain.status === "ACTIVE"
                    ? "text-emerald-400"
                    : domain.status === "FAILED"
                      ? "text-red-400"
                      : "text-amber-300"
                )}
              >
                {domain.status.toLowerCase()}
              </span>
            </div>

            {domain.lastError && (
              <p className="text-xs text-red-300/80">{domain.lastError}</p>
            )}

            {domain.type === "CUSTOM" && domain.status !== "ACTIVE" && domain.verificationToken && (
              <div className="flex flex-col gap-2 rounded-lg border border-white/10 bg-white/[0.02] p-3 text-xs">
                <p className="text-white/60">
                  Publish these two records with your DNS provider, then verify.
                </p>
                <div className="grid gap-1 font-mono text-white/75">
                  <p>
                    TXT {" "}
                    <span className="text-white/50">_bikry-challenge.{domain.hostname}</span>{" "}
                    = {domain.verificationToken}
                  </p>
                  <p>
                    CNAME <span className="text-white/50">{domain.hostname}</span> ={" "}
                    {domain.cnameTarget}
                  </p>
                </div>
                <p className="text-white/35">
                  Verification checks both. DNS changes can take a while to
                  propagate.
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              {domain.type === "CUSTOM" && domain.status !== "ACTIVE" && domain.verificationToken && (
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    run(
                      () =>
                        verifyCustomDomain({
                          workspaceSlug,
                          storeId,
                          domainId: domain.id,
                        }),
                      "Domain verified."
                    )
                  }
                  className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
                >
                  Verify
                </Button>
              )}

              {domain.type === "CUSTOM" && domain.status === "ACTIVE" && !domain.isCanonical && (
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    run(
                      () => setCanonicalDomain({ workspaceSlug, storeId, domainId: domain.id }),
                      "This domain is now canonical."
                    )
                  }
                  className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
                >
                  Make canonical
                </Button>
              )}

              {domain.type === "CUSTOM" && (
                <div className="flex items-center gap-2">
                  <Input
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="Reason"
                    aria-label="Reason for removing the domain"
                    className="h-9 w-40 text-xs"
                  />
                  <Button
                    variant="outline"
                    disabled={pending || reason.trim().length === 0}
                    onClick={() =>
                      run(
                        () =>
                          removeCustomDomain({
                            workspaceSlug,
                            storeId,
                            domainId: domain.id,
                            reason,
                          }),
                        "Domain removed."
                      )
                    }
                    className="h-9 rounded-lg border-red-500/30 bg-transparent text-sm text-red-400 hover:bg-red-500/10 hover:text-red-300"
                  >
                    Remove
                  </Button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
