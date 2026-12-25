"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  checkCourierBalanceAction,
  removeCourierIntegration,
  saveCourierIntegration,
} from "@/lib/courier/actions"
import type { CourierSettings } from "@/lib/courier/queries"
import { COURIER_PROVIDER_NAMES } from "@/lib/courier/registry"
import {
  COURIER_PROVIDER_KEYS,
  type CourierProviderKey,
} from "@/lib/courier/types"
import { formatPrice } from "@/lib/stores/schema"

type ProviderCopy = {
  apiLabel: string
  secretLabel: string
  apiPlaceholder: string
  secretPlaceholder: string
  pickupPlaceholder: string
  pickupHint: string
  needsSecret: boolean
  needsLogin: boolean
}

const PROVIDER_COPY: Record<CourierProviderKey, ProviderCopy> = {
  STEADFAST: {
    apiLabel: "Steadfast API key",
    secretLabel: "Steadfast Secret-Key",
    apiPlaceholder: "Paste Api-Key",
    secretPlaceholder: "Paste Secret-Key",
    pickupPlaceholder: "From your Steadfast merchant panel (optional)",
    pickupHint: "Optional pickup store id from your Steadfast merchant panel.",
    needsSecret: true,
    needsLogin: false,
  },
  PATHAO: {
    apiLabel: "Pathao Client ID",
    secretLabel: "Pathao Client secret",
    apiPlaceholder: "Paste Client ID",
    secretPlaceholder: "Paste Client secret",
    pickupPlaceholder: "Numeric store id from your Pathao merchant panel",
    pickupHint:
      "Pathao requires the numeric store id from your Pathao merchant panel.",
    needsSecret: true,
    needsLogin: true,
  },
  REDX: {
    apiLabel: "RedX API access token",
    secretLabel: "RedX secret (not required)",
    apiPlaceholder: "Paste API-ACCESS-TOKEN",
    secretPlaceholder: "Not used by RedX",
    pickupPlaceholder: "Numeric pickup store id from RedX",
    pickupHint: "RedX requires the numeric pickup store id from your RedX panel.",
    needsSecret: false,
    needsLogin: false,
  },
}

/**
 * Per-store courier settings for Steadfast, Pathao and RedX.
 *
 * Credentials are write-only: the merchant pastes them, they are encrypted
 * server-side per workspace/store/provider before storage, and no query or page
 * ever returns them. Leaving credential fields blank keeps the stored values;
 * entering a complete set replaces them and resets verification.
 */
export function CourierSettingsForm({
  workspaceSlug,
  storeId,
  settings,
}: {
  workspaceSlug: string
  storeId: string
  settings: CourierSettings
}) {
  const [provider, setProvider] = useState<CourierProviderKey>("STEADFAST")

  const integration =
    settings.integrations.find((entry) => entry.provider === provider) ?? null

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.05] px-4 py-3 text-xs leading-relaxed text-amber-200/85">
        Steadfast, Pathao and RedX support is implemented against each
        provider&rsquo;s documented API shape but is{" "}
        <span className="font-semibold">UNVERIFIED live</span> and covered by
        mocked HTTP tests only. Test with a real parcel before relying on it for
        live orders.
      </div>

      {settings.error && (
        <p className="rounded-lg border border-red-500/30 bg-red-500/[0.06] p-3 text-sm text-red-300">
          {settings.error}
        </p>
      )}

      <div
        role="tablist"
        aria-label="Courier provider"
        className="flex flex-wrap gap-2"
      >
        {COURIER_PROVIDER_KEYS.map((key) => {
          const row =
            settings.integrations.find((entry) => entry.provider === key) ?? null
          const active = provider === key

          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setProvider(key)}
              className={
                active
                  ? "flex items-center gap-2 rounded-lg border border-[#FF5C00]/40 bg-[#FF5C00]/10 px-3 py-2 text-sm font-medium text-[#FF5C00]"
                  : "flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-sm font-medium text-white/60 transition-colors hover:bg-white/5 hover:text-white"
              }
            >
              {COURIER_PROVIDER_NAMES[key]}
              {row?.enabled && (
                <span className="rounded border border-emerald-500/40 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-400 uppercase">
                  Enabled
                </span>
              )}
            </button>
          )
        })}
      </div>

      <ProviderSettingsForm
        key={provider}
        provider={provider}
        workspaceSlug={workspaceSlug}
        storeId={storeId}
        integration={integration}
      />
    </div>
  )
}

function ProviderSettingsForm({
  provider,
  workspaceSlug,
  storeId,
  integration,
}: {
  provider: CourierProviderKey
  workspaceSlug: string
  storeId: string
  integration: CourierSettings["integrations"][number] | null
}) {
  const router = useRouter()
  const copy = PROVIDER_COPY[provider]
  const providerName = COURIER_PROVIDER_NAMES[provider]

  const [enabled, setEnabled] = useState(integration?.enabled ?? false)
  const [apiKey, setApiKey] = useState("")
  const [secretKey, setSecretKey] = useState("")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [pickupStoreId, setPickupStoreId] = useState(
    integration?.pickupStoreId ?? ""
  )
  const [pickupAddress, setPickupAddress] = useState(
    integration?.pickupAddress ?? ""
  )
  const [pickupPhone, setPickupPhone] = useState(integration?.pickupPhone ?? "")
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null
  )
  const [balance, setBalance] = useState<number | null>(null)
  const [pending, startTransition] = useTransition()

  const hasStoredCredentials = integration?.hasCredentials ?? false

  function run(
    work: () => Promise<
      { ok: true; message: string } | { ok: false; error: string }
    >
  ) {
    startTransition(async () => {
      const result = await work()

      setMessage(
        result.ok
          ? { ok: true, text: result.message }
          : { ok: false, text: result.error }
      )

      if (result.ok) {
        router.refresh()
      }
    })
  }

  function checkBalance() {
    startTransition(async () => {
      const result = await checkCourierBalanceAction({
        workspaceSlug,
        storeId,
        provider,
      })

      if (result.ok) {
        setBalance(result.balance)
        setMessage({
          ok: true,
          text: `Connected to ${providerName} successfully.`,
        })
      } else {
        setBalance(null)
        setMessage({ ok: false, text: result.error })
      }

      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-5">
        <div className="grid gap-2">
          <Label htmlFor="courier-api-key">{copy.apiLabel}</Label>
          <Input
            id="courier-api-key"
            type="password"
            autoComplete="off"
            placeholder={
              hasStoredCredentials ? "•••••••• (stored)" : copy.apiPlaceholder
            }
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </div>

        {copy.needsSecret && (
          <div className="grid gap-2">
            <Label htmlFor="courier-secret-key">{copy.secretLabel}</Label>
            <Input
              id="courier-secret-key"
              type="password"
              autoComplete="off"
              placeholder={
                hasStoredCredentials
                  ? "•••••••• (stored)"
                  : copy.secretPlaceholder
              }
              value={secretKey}
              onChange={(event) => setSecretKey(event.target.value)}
            />
          </div>
        )}

        {copy.needsLogin && (
          <>
            <div className="grid gap-2">
              <Label htmlFor="courier-username">Pathao username</Label>
              <Input
                id="courier-username"
                autoComplete="off"
                placeholder={
                  hasStoredCredentials ? "•••••••• (stored)" : "Merchant email"
                }
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="courier-password">Pathao password</Label>
              <Input
                id="courier-password"
                type="password"
                autoComplete="off"
                placeholder={
                  hasStoredCredentials
                    ? "•••••••• (stored)"
                    : "Merchant password"
                }
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          </>
        )}

        <p className="text-xs text-white/40">
          {hasStoredCredentials
            ? "Credentials are stored encrypted at rest and never shown again. Leave them blank to keep them, or enter a new set to replace them."
            : "Stored encrypted at rest with AES-256-GCM and never shown again."}
        </p>

        <div className="grid gap-2">
          <Label htmlFor="courier-pickup-store">Pickup store id</Label>
          <Input
            id="courier-pickup-store"
            value={pickupStoreId}
            onChange={(event) => setPickupStoreId(event.target.value)}
            placeholder={copy.pickupPlaceholder}
          />
          <p className="text-xs text-white/40">{copy.pickupHint}</p>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="courier-pickup-address">
            Pickup address (optional)
          </Label>
          <Textarea
            id="courier-pickup-address"
            rows={3}
            value={pickupAddress}
            onChange={(event) => setPickupAddress(event.target.value)}
            placeholder={`Where ${providerName} should collect parcels`}
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="courier-pickup-phone">Pickup phone (optional)</Label>
          <Input
            id="courier-pickup-phone"
            value={pickupPhone}
            onChange={(event) => setPickupPhone(event.target.value)}
            placeholder="01XXXXXXXXX"
          />
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-white/10 px-4 py-3">
          <div>
            <p className="text-sm text-white/85">
              {providerName} booking enabled
            </p>
            <p className="text-xs text-white/40">
              Allows booking consignments and syncing status for orders in this
              store.
            </p>
          </div>
          <Switch checked={enabled} onCheckedChange={setEnabled} />
        </div>
      </div>

      {message && (
        <p
          role="status"
          className={message.ok ? "text-sm text-emerald-400" : "text-sm text-red-400"}
        >
          {message.text}
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          disabled={pending}
          onClick={() =>
            run(() =>
              saveCourierIntegration({
                workspaceSlug,
                storeId,
                provider,
                enabled,
                apiKey,
                secretKey,
                username,
                password,
                pickupStoreId,
                pickupAddress,
                pickupPhone,
              })
            )
          }
          className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save"}
        </Button>

        <Button
          type="button"
          variant="outline"
          disabled={pending || !hasStoredCredentials}
          onClick={checkBalance}
          className="h-10 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white disabled:opacity-60"
        >
          Check connection &amp; balance
        </Button>

        {integration && (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() =>
              run(() =>
                removeCourierIntegration({ workspaceSlug, storeId, provider })
              )
            }
            className="h-10 rounded-lg border-red-500/30 bg-transparent text-sm text-red-400 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-60"
          >
            Remove
          </Button>
        )}
      </div>

      {balance !== null && (
        <p className="text-sm text-white/70">
          {providerName} current balance:{" "}
          <span className="font-medium text-white">
            {formatPrice(Math.round(balance * 100), "BDT")}
          </span>
        </p>
      )}

      {integration?.lastVerificationStatus && (
        <p className="text-xs text-white/40">
          Last checked{" "}
          {integration.lastVerifiedAt?.slice(0, 19).replace("T", " ")} UTC ·{" "}
          {integration.lastVerificationStatus}
          {integration.lastVerificationError
            ? ` — ${integration.lastVerificationError}`
            : ""}
        </p>
      )}
    </div>
  )
}
