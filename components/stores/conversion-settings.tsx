"use client"

import { useState, useTransition } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import {
  removeConversionIntegration,
  saveConversionIntegration,
  verifyConversionIntegration,
} from "@/lib/conversions/actions"
import type { ConversionSettings } from "@/lib/conversions/queries"

/**
 * The per-store Meta integration form.
 *
 * The token is write-only: it is entered, saved, and never returned. What the
 * form shows afterwards is the hint and the last verification, which is enough
 * for a merchant to know a token is configured and whether it works.
 *
 * One independent configuration per store is the point (requirement 18.4), so
 * this is scoped to a single store and says nothing about the workspace's others.
 */
export function ConversionSettingsForm({
  workspaceSlug,
  storeId,
  settings,
}: {
  workspaceSlug: string
  storeId: string
  settings: ConversionSettings
}) {
  const integration = settings.integration

  const [pixelId, setPixelId] = useState(integration?.pixelId ?? "")
  const [token, setToken] = useState("")
  const [testEventCode, setTestEventCode] = useState(integration?.testEventCode ?? "")
  const [enabled, setEnabled] = useState(integration?.enabled ?? false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  function run(work: () => Promise<{ ok: true; message: string } | { ok: false; error: string }>) {
    startTransition(async () => {
      const result = await work()

      setMessage(
        result.ok ? { ok: true, text: result.message } : { ok: false, text: result.error }
      )
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid max-w-lg gap-5">
        <div className="grid gap-2">
          <Label htmlFor="pixel-id">Pixel ID</Label>
          <Input
            id="pixel-id"
            inputMode="numeric"
            placeholder="123456789012345"
            value={pixelId}
            onChange={(event) => setPixelId(event.target.value)}
          />
          <p className="text-xs text-white/40">
            The numeric id from Meta Events Manager. It is public - it appears in
            your storefront page.
          </p>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="token">Conversions API access token</Label>
          <Input
            id="token"
            type="password"
            autoComplete="off"
            placeholder={integration?.hasToken ? "•••••••• (stored)" : "Paste a token"}
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
          <p className="text-xs text-white/40">
            {integration?.hasToken
              ? `A token is stored (${integration.tokenHint ?? "hidden"}). Leave blank to keep it, or paste a new one to replace it.`
              : "Stored encrypted and never shown again. Only the server uses it."}
          </p>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="test-code">Test event code (optional)</Label>
          <Input
            id="test-code"
            placeholder="TEST12345"
            value={testEventCode}
            onChange={(event) => setTestEventCode(event.target.value)}
          />
          <p className="text-xs text-white/40">
            Sends events to Meta&apos;s Test Events tab instead of your live
            reporting. Remove it before relying on real conversions.
          </p>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-white/10 px-4 py-3">
          <div>
            <p className="text-sm text-white/85">Tracking enabled</p>
            <p className="text-xs text-white/40">
              Loads the Pixel and sends server-side purchases.
            </p>
          </div>
          <Switch checked={enabled} onCheckedChange={setEnabled} />
        </div>
      </div>

      {message && (
        <p
          className={
            message.ok ? "text-sm text-emerald-400" : "text-sm text-red-400"
          }
        >
          {message.text}
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <Button
          disabled={pending}
          onClick={() =>
            run(() =>
              saveConversionIntegration({
                workspaceSlug,
                storeId,
                pixelId,
                testEventCode,
                enabled,
                token,
              })
            )
          }
          className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save"}
        </Button>

        <Button
          variant="outline"
          disabled={pending || !integration?.hasToken}
          onClick={() =>
            run(() => verifyConversionIntegration({ workspaceSlug, storeId }))
          }
          className="h-10 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
        >
          Send test event
        </Button>

        {integration && (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() =>
              run(() =>
                removeConversionIntegration({ workspaceSlug, storeId })
              )
            }
            className="h-10 rounded-lg border-red-500/30 bg-transparent text-sm text-red-400 hover:bg-red-500/10 hover:text-red-300"
          >
            Remove
          </Button>
        )}
      </div>

      {integration?.lastVerificationStatus && (
        <p className="text-xs text-white/40">
          Last checked {integration.lastVerifiedAt?.slice(0, 19).replace("T", " ")} UTC ·{" "}
          {integration.lastVerificationStatus}
          {integration.lastVerificationError
            ? ` — ${integration.lastVerificationError}`
            : ""}
        </p>
      )}

      {settings.deliveries.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
            Recent deliveries
          </h2>
          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {settings.deliveries.map((delivery) => (
              <li
                key={delivery.id}
                className="flex items-start justify-between gap-4 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="text-xs text-white/60">
                    {delivery.createdAt.slice(0, 19).replace("T", " ")} UTC
                  </p>
                  {delivery.lastError && (
                    <p className="mt-0.5 truncate text-xs text-red-400/80">
                      {delivery.lastError}
                    </p>
                  )}
                </div>
                <span
                  className={
                    delivery.status === "DELIVERED"
                      ? "shrink-0 text-xs font-medium text-emerald-400"
                      : delivery.status === "FAILED"
                        ? "shrink-0 text-xs font-medium text-red-400"
                        : "shrink-0 text-xs font-medium text-white/50"
                  }
                >
                  {delivery.status.toLowerCase()}
                  {delivery.attempts > 0 ? ` · ${delivery.attempts}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
