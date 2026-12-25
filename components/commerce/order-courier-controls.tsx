"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { CourierStatusBadge } from "@/components/commerce/courier-status-badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  bookOrderWithCourier,
  syncOrderCourierStatusAction,
} from "@/lib/courier/actions"
import {
  COURIER_PROVIDER_NAMES,
  courierTrackingUrl,
  pickEnabledCourierProvider,
} from "@/lib/courier/registry"
import type {
  CourierIntegrationView,
  CourierShipmentView,
} from "@/lib/courier/repository"
import {
  isCourierShipmentRetryable,
  type CourierProviderKey,
} from "@/lib/courier/types"
import { formatPrice } from "@/lib/stores/schema"

/**
 * Courier status and booking controls for one order.
 *
 * COD is the amount still due: the full order total for an unpaid order, zero
 * once the order has been paid online. The address/phone fields default to what
 * the order captured (notes/phone) and can be corrected before booking without
 * being copied into courier storage.
 */
export function OrderCourierControls({
  workspaceSlug,
  storeId,
  orderId,
  canManage,
  shipment,
  integrations,
  stateError,
  defaultAddress,
  defaultPhone,
  dueMinor,
  currency,
}: {
  workspaceSlug: string
  storeId: string | null
  orderId: string
  canManage: boolean
  shipment: CourierShipmentView | null
  integrations: CourierIntegrationView[]
  stateError: string | null
  defaultAddress: string
  defaultPhone: string
  dueMinor: number
  currency: string
}) {
  const router = useRouter()
  const [address, setAddress] = useState(defaultAddress)
  const [phone, setPhone] = useState(defaultPhone)
  const [note, setNote] = useState("")
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null
  )
  const [pending, startTransition] = useTransition()

  const enabledIntegrations = integrations.filter(
    (integration) => integration.enabled && integration.hasCredentials
  )
  const integrationReady = enabledIntegrations.length > 0
  const initialProvider: CourierProviderKey =
    shipment?.provider ??
    pickEnabledCourierProvider(enabledIntegrations) ??
    enabledIntegrations[0]?.provider ??
    "STEADFAST"
  const [selectedProvider, setSelectedProvider] =
    useState<CourierProviderKey>(initialProvider)

  const trackingUrl = shipment
    ? courierTrackingUrl(
        shipment.provider,
        shipment.trackingCode,
        shipment.consignmentId
      )
    : null

  function providerPicker() {
    if (enabledIntegrations.length <= 1 && !shipment) return null

    const options = enabledIntegrations.map(
      (integration) => integration.provider
    )
    if (!options.includes(selectedProvider)) {
      options.unshift(selectedProvider)
    }

    return (
      <label className="flex flex-col gap-2">
        <span className="text-xs text-white/50">Courier provider</span>
        <select
          value={selectedProvider}
          onChange={(event) =>
            setSelectedProvider(event.target.value as CourierProviderKey)
          }
          className="h-9 rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white focus-visible:border-[#FF5C00] focus-visible:ring-3 focus-visible:ring-[#FF5C00]/30 focus-visible:outline-none"
        >
          {options.map((key) => (
            <option key={key} value={key}>
              {COURIER_PROVIDER_NAMES[key]}
            </option>
          ))}
        </select>
      </label>
    )
  }

  function book() {
    setMessage(null)

    startTransition(async () => {
      const result = await bookOrderWithCourier({
        workspaceSlug,
        orderId,
        provider: selectedProvider,
        recipientAddress: address,
        recipientPhone: phone,
        note,
      })

      if (!result.ok) {
        setMessage({ ok: false, text: result.error })
        return
      }

      setMessage({
        ok: true,
        text: `Booked with ${COURIER_PROVIDER_NAMES[selectedProvider]}.`,
      })
      router.refresh()
    })
  }

  function sync() {
    setMessage(null)

    startTransition(async () => {
      const result = await syncOrderCourierStatusAction({
        workspaceSlug,
        orderId,
      })

      if (!result.ok) {
        setMessage({ ok: false, text: result.error })
        return
      }

      setMessage({
        ok: true,
        text: result.changed ? "Courier status updated." : "Courier status is up to date.",
      })
      router.refresh()
    })
  }

  if (stateError) {
    return <p className="text-sm text-red-400">{stateError}</p>
  }

  if (!shipment) {
    if (!canManage) {
      return (
        <p className="text-sm text-white/40">
          Not booked with a courier.
        </p>
      )
    }

    if (!integrationReady) {
      return (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-white/50">
            Courier booking is not enabled for this store yet.
          </p>
          {storeId && (
            <Link
              href={`/dashboard/${workspaceSlug}/stores/${storeId}/courier`}
              className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
            >
              Configure courier settings &rarr;
            </Link>
          )}
        </div>
      )
    }

    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-white/60">
          {dueMinor > 0
            ? `Cash on delivery: ${formatPrice(dueMinor, currency)}`
            : "Already paid online — no cash will be collected."}
        </p>

        {providerPicker()}

        <label className="flex flex-col gap-2">
          <span className="text-xs text-white/50">Delivery address</span>
          <Textarea
            rows={2}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="House, road, area, city"
            className="min-h-0 rounded-lg border-white/15 bg-white/[0.03] px-3 py-2 text-sm text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-3 focus-visible:ring-[#FF5C00]/30 focus-visible:outline-none"
          />
        </label>

        <label className="flex flex-col gap-2">
          <span className="text-xs text-white/50">Recipient phone</span>
          <Input
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="01XXXXXXXXX"
            className="h-9 border-white/15 bg-white/[0.03] text-sm"
          />
        </label>

        <label className="flex flex-col gap-2">
          <span className="text-xs text-white/50">
            Courier note <span className="text-white/30">(optional)</span>
          </span>
          <Input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Handling instructions"
            maxLength={300}
            className="h-9 border-white/15 bg-white/[0.03] text-sm"
          />
        </label>

        {message && (
          <p
            role="status"
            className={message.ok ? "text-sm text-emerald-400" : "text-sm text-red-400"}
          >
            {message.text}
          </p>
        )}

        <Button
          type="button"
          disabled={pending}
          onClick={book}
          className="h-9 w-fit rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
        >
          {pending
            ? "Booking…"
            : `Book with ${COURIER_PROVIDER_NAMES[selectedProvider]}`}
        </Button>
      </div>
    )
  }

  const canRetry = isCourierShipmentRetryable(shipment)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <CourierStatusBadge status={shipment.status} />
        {shipment.trackingCode && (
          <span className="font-mono text-xs text-white/50">
            {shipment.trackingCode}
          </span>
        )}
      </div>

      <div className="flex flex-col gap-1 text-xs text-white/45">
        <p>Courier: {COURIER_PROVIDER_NAMES[shipment.provider]}</p>
        {shipment.consignmentId && (
          <p>
            Consignment{" "}
            <span className="font-mono text-white/65">
              {shipment.consignmentId}
            </span>
          </p>
        )}
        <p>
          Cash on delivery:{" "}
          {formatPrice(shipment.codAmountMinor, currency)}
          {shipment.attempts > 1 ? ` · attempt ${shipment.attempts}` : ""}
        </p>
        {shipment.lastStatusSyncedAt && (
          <p>
            Last synced{" "}
            {shipment.lastStatusSyncedAt.slice(0, 19).replace("T", " ")} UTC
          </p>
        )}
      </div>

      {shipment.lastError && (
        <p className="rounded-lg border border-red-500/25 bg-red-500/[0.05] px-3 py-2 text-xs text-red-300">
          {shipment.lastError}
        </p>
      )}

      {trackingUrl && (
        <a
          href={trackingUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="w-fit text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          Track parcel &rarr;
        </a>
      )}

      {canManage && canRetry && (
        <div className="flex flex-col gap-2 rounded-lg border border-white/10 p-3">
          <p className="text-xs text-white/45">
            Fix the details and retry the booking. The failed attempt stays in
            the audit log.
          </p>
          {providerPicker()}
          <Textarea
            rows={2}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="Delivery address"
            className="min-h-0 rounded-lg border-white/15 bg-white/[0.03] px-3 py-2 text-sm text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-3 focus-visible:ring-[#FF5C00]/30 focus-visible:outline-none"
          />
          <Input
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="Recipient phone"
            className="h-9 border-white/15 bg-white/[0.03] text-sm"
          />
          <Button
            type="button"
            disabled={pending}
            onClick={book}
            className="h-9 w-fit rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
          >
            {pending ? "Retrying…" : "Retry booking"}
          </Button>
        </div>
      )}

      {message && (
        <p
          role="status"
          className={message.ok ? "text-sm text-emerald-400" : "text-sm text-red-400"}
        >
          {message.text}
        </p>
      )}

      {canManage &&
        shipment.status !== "PENDING" &&
        (shipment.consignmentId || shipment.trackingCode) && (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={sync}
            className="h-9 w-fit rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white disabled:opacity-60"
          >
            {pending ? "Checking…" : "Sync status"}
          </Button>
        )}

      {!canManage && (
        <p className="text-xs text-white/35">
          Your role can see courier status but not book or sync it.
        </p>
      )}
    </div>
  )
}
