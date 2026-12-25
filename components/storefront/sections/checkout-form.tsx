"use client"

import { useEffect, useRef, useState } from "react"

import { trackStorefrontEvent } from "@/lib/analytics/client"
import {
  COD_ADVANCE_STATUS_LABELS,
  COD_DELIVERY_ZONES,
  COD_ZONE_LABELS,
  computeCodTotals,
  isCodDeliveryZone,
  type CodDeliveryZone,
  type StorefrontCheckoutOptions,
} from "@/lib/commerce/cod"
import { randomClientId } from "@/lib/client-id"
import { BD_PHONE_ERROR, normalizeBdPhone } from "@/lib/locale/bd"
import {
  CHECKOUT_QUANTITIES,
  type CheckoutFormProps,
} from "@/lib/sections/definitions/checkout-form"
import { formatPrice } from "@/lib/stores/schema"

import { useStorefrontData, useStorefrontTheme } from "../context"
import { SectionHeading, SectionShell } from "../section-shell"

/**
 * The order form.
 *
 * A client component because it is the one section that does something rather
 * than display something: it collects the shopper's details and posts them to
 * the checkout API, which derives the price from the database and replies with
 * where to send them to pay.
 *
 * Deliberately minimal. Name, email, quantity, and two optional fields the
 * merchant can switch on - every extra field is a reason to abandon a
 * single-product checkout.
 */

type Status = "idle" | "submitting"

/** One entry from the public provider list. Names only, never credentials. */
type ProviderOption = {
  key: string
  label: string
  isTest: boolean
}

export function CheckoutFormSection({ props }: { props: CheckoutFormProps }) {
  const theme = useStorefrontTheme()
  const data = useStorefrontData()

  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [phone, setPhone] = useState("")
  const [notes, setNotes] = useState("")
  const [quantity, setQuantity] = useState(1)
  const [consent, setConsent] = useState(false)
  const [couponCode, setCouponCode] = useState("")
  const [variantId, setVariantId] = useState<string | null>(null)
  const [status, setStatus] = useState<Status>("idle")
  const [error, setError] = useState<string | null>(null)

  const [providers, setProviders] = useState<ProviderOption[]>([])
  const [provider, setProvider] = useState<string | null>(null)
  const [paymentMethod, setPaymentMethod] = useState<"online" | "cod">("online")
  const [checkoutOptions, setCheckoutOptions] =
    useState<StorefrontCheckoutOptions | null>(null)
  const [deliveryZone, setDeliveryZone] = useState<CodDeliveryZone | "">("")
  const [deliveryAddress, setDeliveryAddress] = useState("")
  const [advanceTrxId, setAdvanceTrxId] = useState("")
  const [advanceSender, setAdvanceSender] = useState("")

  /**
   * Which payment methods exist is a property of the deployment, not of the
   * page, so it cannot come from the section's own props: those are content the
   * merchant wrote and are frozen into the published revision. Fetched once on
   * mount from public, cacheable endpoints.
   *
   * Failing to load providers is not fatal. The order route falls back to the
   * deployment's default provider, so a shopper can still pay - they just do not
   * get to choose. Delivery/COD options are per store; if they fail to load the
   * form stays on the online flow.
   */
  useEffect(() => {
    let cancelled = false

    const load = async () => {
      // Bounded: a hung endpoint must not hang the form (or, in the editor
      // preview, the whole page's network). Load failure is non-fatal above.
      const [providersResponse, optionsResponse] = await Promise.all([
        fetch("/api/v1/public/payment-providers", {
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null),
        fetch("/api/v1/public/checkout-options", {
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null),
      ])

      try {
        if (providersResponse?.ok) {
          const payload = (await providersResponse.json()) as {
            providers?: ProviderOption[]
          }
          const list = Array.isArray(payload.providers) ? payload.providers : []

          if (!cancelled) {
            setProviders(list)
            // Pre-selected so the first method is a real answer rather than an
            // empty field a shopper has to notice.
            setProvider(list[0]?.key ?? null)
          }
        }

        if (optionsResponse?.ok) {
          const payload =
            (await optionsResponse.json()) as StorefrontCheckoutOptions

          if (!cancelled) {
            setCheckoutOptions(payload)

            // COD-first when the store has enabled it.
            if (payload?.cod?.enabled) {
              setPaymentMethod("cod")
            }
          }
        }
      } catch {
        // Offline, or the request was blocked. The form still submits.
      }
    }

    void load()

    return () => {
      cancelled = true
    }
  }, [])

  /**
   * One key for the life of this form.
   *
   * The retry path depends on it: a submission that fails on the network is
   * resumed by resubmitting, and the same key means the API returns the order it
   * already created rather than opening a second one and holding a second slot
   * against the merchant's monthly limit.
   */
  const idempotencyKey = useRef<string | null>(null)

  /**
   * Whether this checkout has been reported yet.
   *
   * Emitted once per visit: a form resubmitted after a validation error is the
   * same checkout start, and counting every submit would inflate the funnel
   * most for the shoppers who struggled with it.
   */
  const checkoutTracked = useRef(false)

  const product = data.product
  const isPurchasable = product !== null && product.availability === "AVAILABLE"

  const variants = product?.variants ?? []
  const hasVariants = variants.length > 0
  const chosenVariant = variants.find((variant) => variant.id === variantId) ?? null

  // What the shopper will actually be charged. With options, the product's own
  // price is only what the page advertises; `create_order` prices from the
  // variant row. Showing the product price beside a chosen option would be the
  // page disagreeing with the receipt.
  const unitPriceMinor = hasVariants
    ? (chosenVariant?.priceMinor ?? null)
    : (product?.priceMinor ?? 0)

  const codEnabled = checkoutOptions?.cod?.enabled === true
  const isCod = paymentMethod === "cod" && codEnabled
  const previewUnitPriceMinor =
    unitPriceMinor ??
    (hasVariants
      ? Math.min(...variants.map((variant) => variant.priceMinor))
      : (product?.priceMinor ?? 0))
  const chosenZone: CodDeliveryZone = isCodDeliveryZone(deliveryZone)
    ? deliveryZone
    : "INSIDE_DHAKA"
  const codTotals =
    isCod && checkoutOptions
      ? computeCodTotals({
          unitPriceMinor: previewUnitPriceMinor,
          quantity,
          zone: chosenZone,
          settings: {
            deliveryInsideDhakaMinor: checkoutOptions.delivery.insideDhakaMinor,
            deliveryOutsideDhakaMinor:
              checkoutOptions.delivery.outsideDhakaMinor,
            freeDeliveryThresholdMinor:
              checkoutOptions.delivery.freeDeliveryThresholdMinor,
            advanceType: checkoutOptions.cod.advanceType,
            advanceFixedMinor: checkoutOptions.cod.advanceFixedMinor,
            advancePercent: checkoutOptions.cod.advancePercent,
          },
        })
      : null
  const advanceRequired = (codTotals?.advanceMinor ?? 0) > 0
  /**
   * Minimal incomplete-order hook: once a shopper has typed a name and a valid
   * Bangladeshi phone, send a debounced, fire-and-forget capture. No payment
   * data travels here; the server dedupes phone + store + Dhaka day.
   */
  useEffect(() => {
    if (!props.askForPhone) {
      return
    }

    const trimmedName = name.trim()
    const normalizedPhone = normalizeBdPhone(phone)

    if (!trimmedName || !normalizedPhone) {
      return
    }

    const controller = new AbortController()

    const timeout = window.setTimeout(() => {
      void fetch("/api/v1/public/incomplete-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmedName,
          phone: normalizedPhone,
          variantId: variantId ?? undefined,
          quantity,
        }),
        signal: controller.signal,
        keepalive: true,
      }).catch(() => undefined)
    }, 1500)

    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [name, phone, variantId, quantity, props.askForPhone])

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault()

    if (status === "submitting") {
      return
    }

    if (isCod) {
      if (!normalizeBdPhone(phone)) {
        setError(BD_PHONE_ERROR)
        return
      }

      if (!isCodDeliveryZone(deliveryZone)) {
        setError("Choose inside or outside Dhaka.")
        return
      }

      if (deliveryAddress.trim().length < 3) {
        setError("Enter a delivery address.")
        return
      }

      if (advanceRequired) {
        if (advanceTrxId.trim().length < 4) {
          setError("Enter the advance payment transaction ID.")
          return
        }

        if (advanceSender.trim().length === 0) {
          setError("Enter the sender number or name.")
          return
        }
      }
    }

    if (!checkoutTracked.current) {
      checkoutTracked.current = true
      trackStorefrontEvent("INITIATE_CHECKOUT", window.location.pathname)
    }

    idempotencyKey.current ??= randomClientId()

    setStatus("submitting")
    setError(null)

    try {
      const response = await fetch("/api/v1/public/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          quantity,
          customer: {
            name,
            email,
            phone: props.askForPhone || isCod ? phone : "",
            notes: props.askForNotes ? notes : "",
          },
          consent: props.consentLabel ? { marketing: consent } : {},
          variantId: variantId ?? undefined,
          paymentMethod: isCod ? "cod" : "online",
          provider: isCod ? undefined : (provider ?? undefined),
          deliveryZone: isCod ? (deliveryZone || undefined) : undefined,
          deliveryAddress: isCod
            ? deliveryAddress.trim() || undefined
            : undefined,
          advanceTrxId:
            isCod && advanceRequired
              ? advanceTrxId.trim() || undefined
              : undefined,
          advanceSender:
            isCod && advanceRequired
              ? advanceSender.trim() || undefined
              : undefined,
          couponCode: couponCode.trim() || undefined,
          idempotencyKey: idempotencyKey.current,
        }),
      })

      const payload = (await response.json()) as {
        message?: string
        redirectUrl?: string
      }

      if (!response.ok || !payload.redirectUrl) {
        setError(payload.message ?? "We could not start your order.")
        setStatus("idle")
        return
      }

      // A full navigation, not a router push: the payment page is a different
      // origin as far as the storefront is concerned, and this is the shopper
      // handing over to the provider (or, for COD, to their order page).
      window.location.assign(payload.redirectUrl)
    } catch {
      setError("We could not reach the store. Check your connection and try again.")
      setStatus("idle")
    }
  }

  const inputStyle: React.CSSProperties = {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    color: theme.textPrimary,
  }

  const labelStyle: React.CSSProperties = { color: theme.textMuted }

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      {/* Targets the `/checkout` link the page defaults point at, so a hero
          button lands on the form rather than at the top of the page. */}
      <div id="checkout" className="scroll-mt-8">
        <SectionHeading heading={props.heading} subheading={props.subheading} />

        <div className="mt-8 max-w-lg">
          {!isPurchasable ? (
            <p
              className="rounded-xl border px-4 py-3 text-sm"
              style={{ borderColor: theme.border, color: theme.textMuted }}
            >
              {product === null
                ? "This store has not added its product yet."
                : "This product is not available to order right now."}
            </p>
          ) : (
            <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
              <div className="flex items-center justify-between rounded-xl border px-4 py-3" style={{ borderColor: theme.border }}>
                <span className="text-sm" style={labelStyle}>
                  {product.title}
                  {chosenVariant && ` — ${chosenVariant.name}`}
                </span>
                <span className="text-sm font-semibold" style={{ color: theme.textPrimary }}>
                  {unitPriceMinor === null
                    ? `From ${formatPrice(Math.min(...variants.map((variant) => variant.priceMinor)), product.currency)}`
                    : formatPrice(unitPriceMinor, product.currency)}
                </span>
              </div>

              {hasVariants && (
                <fieldset className="flex flex-col gap-3">
                  <legend className="text-sm" style={labelStyle}>
                    Choose an option
                  </legend>

                  <div className="flex flex-col gap-2">
                    {variants.map((variant) => (
                      <label
                        key={variant.id}
                        className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-4 py-3"
                        style={{
                          borderColor:
                            variantId === variant.id ? theme.accent : theme.border,
                          backgroundColor: theme.surface,
                        }}
                      >
                        <span className="flex items-center gap-3">
                          <input
                            type="radio"
                            name="variant"
                            value={variant.id}
                            checked={variantId === variant.id}
                            onChange={() => setVariantId(variant.id)}
                            className="size-4"
                            style={{ accentColor: theme.accent }}
                          />
                          <span className="text-sm" style={{ color: theme.textPrimary }}>
                            {variant.name}
                          </span>
                        </span>

                        <span className="text-sm" style={{ color: theme.textMuted }}>
                          {formatPrice(variant.priceMinor, product.currency)}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}

              <label className="flex flex-col gap-2">
                <span className="text-sm" style={labelStyle}>
                  Your name
                </span>
                <input
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="name"
                  maxLength={200}
                  className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2 focus:ring-white/40"
                  style={inputStyle}
                />
              </label>

              <label className="flex flex-col gap-2">
                <span className="text-sm" style={labelStyle}>
                  Email address
                </span>
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  maxLength={320}
                  className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2 focus:ring-white/40"
                  style={inputStyle}
                />
              </label>

              {(props.askForPhone || isCod) && (
                <label className="flex flex-col gap-2">
                  <span className="text-sm" style={labelStyle}>
                    Phone number
                  </span>
                  <input
                    type="tel"
                    required={isCod}
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                    autoComplete="tel"
                    inputMode="tel"
                    placeholder={isCod ? "+8801XXXXXXXXX" : "01XXXXXXXXX"}
                    maxLength={40}
                    className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2 focus:ring-white/40"
                    style={inputStyle}
                  />
                  <span className="text-xs" style={{ color: theme.textMuted }}>
                    {isCod
                      ? "Bangladeshi mobile number for delivery, e.g. 01XXXXXXXXX or +8801XXXXXXXXX."
                      : "Bangladeshi mobile number, e.g. 01XXXXXXXXX."}
                  </span>
                </label>
              )}

              <label className="flex flex-col gap-2">
                <span className="text-sm" style={labelStyle}>
                  Quantity
                </span>
                <select
                  value={quantity}
                  onChange={(event) => setQuantity(Number(event.target.value))}
                  className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2 focus:ring-white/40"
                  style={inputStyle}
                >
                  {CHECKOUT_QUANTITIES.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>

              {isCod && checkoutOptions && codTotals && (
                <>
                  <label className="flex flex-col gap-2">
                    <span className="text-sm" style={labelStyle}>
                      Delivery address
                    </span>
                    <textarea
                      required
                      value={deliveryAddress}
                      onChange={(event) =>
                        setDeliveryAddress(event.target.value)
                      }
                      rows={3}
                      maxLength={500}
                      placeholder="House, road, area, district"
                      className="rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-white/40"
                      style={inputStyle}
                    />
                  </label>

                  <label className="flex flex-col gap-2">
                    <span className="text-sm" style={labelStyle}>
                      Delivery area
                    </span>
                    <select
                      required
                      value={deliveryZone}
                      onChange={(event) =>
                        setDeliveryZone(
                          isCodDeliveryZone(event.target.value)
                            ? event.target.value
                            : ""
                        )
                      }
                      className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2 focus:ring-white/40"
                      style={inputStyle}
                    >
                      <option value="">Choose an area</option>
                      {COD_DELIVERY_ZONES.map((zone) => (
                        <option key={zone} value={zone}>
                          {COD_ZONE_LABELS[zone]} —{" "}
                          {formatPrice(
                            zone === "INSIDE_DHAKA"
                              ? checkoutOptions.delivery.insideDhakaMinor
                              : checkoutOptions.delivery.outsideDhakaMinor,
                            product.currency
                          )}
                        </option>
                      ))}
                    </select>
                    {checkoutOptions.delivery.freeDeliveryThresholdMinor !==
                      null && (
                      <span className="text-xs" style={{ color: theme.textMuted }}>
                        Free delivery on orders of{" "}
                        {formatPrice(
                          checkoutOptions.delivery.freeDeliveryThresholdMinor,
                          product.currency
                        )}{" "}
                        or more.
                      </span>
                    )}
                  </label>

                  <div
                    className="flex flex-col gap-1.5 rounded-xl border px-4 py-3 text-sm"
                    style={{
                      borderColor: theme.border,
                      backgroundColor: theme.surface,
                    }}
                  >
                    <div className="flex justify-between" style={labelStyle}>
                      <span>Items</span>
                      <span>{formatPrice(codTotals.subtotalMinor, product.currency)}</span>
                    </div>
                    <div className="flex justify-between" style={labelStyle}>
                      <span>Delivery</span>
                      <span>
                        {codTotals.deliveryChargeMinor === 0
                          ? "Free"
                          : formatPrice(
                              codTotals.deliveryChargeMinor,
                              product.currency
                            )}
                      </span>
                    </div>
                    {codTotals.advanceMinor > 0 && (
                      <div className="flex justify-between" style={labelStyle}>
                        <span>
                          Advance ({COD_ADVANCE_STATUS_LABELS[codTotals.advanceStatus]})
                        </span>
                        <span>
                          - {formatPrice(codTotals.advanceMinor, product.currency)}
                        </span>
                      </div>
                    )}
                    <div
                      className="flex justify-between font-semibold"
                      style={{ color: theme.textPrimary }}
                    >
                      <span>Total</span>
                      <span>{formatPrice(codTotals.totalMinor, product.currency)}</span>
                    </div>
                    <div className="flex justify-between" style={labelStyle}>
                      <span>
                        {codTotals.advanceStatus === "PENDING"
                          ? "Due (until advance is verified)"
                          : "Due on delivery"}
                      </span>
                      <span>
                        {formatPrice(codTotals.amountDueMinor, product.currency)}
                      </span>
                    </div>
                  </div>

                  {advanceRequired && (
                    <div
                      className="flex flex-col gap-3 rounded-xl border px-4 py-3"
                      style={{
                        borderColor: theme.border,
                        backgroundColor: theme.surface,
                      }}
                    >
                      <p className="text-sm font-medium" style={{ color: theme.textPrimary }}>
                        Send {formatPrice(codTotals.advanceMinor, product.currency)}{" "}
                        advance first
                      </p>
                      <p className="text-xs" style={{ color: theme.textMuted }}>
                        Send the advance to one of the store&rsquo;s numbers, then
                        enter the transaction ID and sender below. The amount due
                        on delivery is reduced only after the store verifies it.
                      </p>

                      {checkoutOptions.cod.bkashNumber && (
                        <p className="text-sm" style={{ color: theme.textPrimary }}>
                          bKash:{" "}
                          <span className="font-mono">
                            {checkoutOptions.cod.bkashNumber}
                          </span>
                        </p>
                      )}
                      {checkoutOptions.cod.nagadNumber && (
                        <p className="text-sm" style={{ color: theme.textPrimary }}>
                          Nagad:{" "}
                          <span className="font-mono">
                            {checkoutOptions.cod.nagadNumber}
                          </span>
                        </p>
                      )}
                      {!checkoutOptions.cod.bkashNumber &&
                        !checkoutOptions.cod.nagadNumber && (
                          <p className="text-xs" style={{ color: theme.textMuted }}>
                            The store has not added a payment number yet. Contact
                            them before placing the order.
                          </p>
                        )}

                      <label className="flex flex-col gap-2">
                        <span className="text-sm" style={labelStyle}>
                          Advance transaction ID
                        </span>
                        <input
                          required
                          value={advanceTrxId}
                          onChange={(event) =>
                            setAdvanceTrxId(event.target.value)
                          }
                          maxLength={120}
                          placeholder="Transaction ID from bKash or Nagad"
                          className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2 focus:ring-white/40"
                          style={inputStyle}
                        />
                      </label>

                      <label className="flex flex-col gap-2">
                        <span className="text-sm" style={labelStyle}>
                          Sender number or name
                        </span>
                        <input
                          required
                          value={advanceSender}
                          onChange={(event) =>
                            setAdvanceSender(event.target.value)
                          }
                          maxLength={200}
                          placeholder="Number the advance was sent from"
                          className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2 focus:ring-white/40"
                          style={inputStyle}
                        />
                      </label>
                    </div>
                  )}
                </>
              )}
              <label className="flex flex-col gap-2">
                <span className="text-sm" style={labelStyle}>
                  Coupon code (optional)
                </span>
                <input
                  value={couponCode}
                  onChange={(event) => setCouponCode(event.target.value)}
                  autoCapitalize="characters"
                  maxLength={32}
                  placeholder="EID10"
                  className="h-11 rounded-lg border px-3 text-sm uppercase outline-none focus:ring-2 focus:ring-white/40"
                  style={inputStyle}
                />
              </label>

              {props.askForNotes && (
                <label className="flex flex-col gap-2">
                  <span className="text-sm" style={labelStyle}>
                    Delivery notes
                  </span>
                  <textarea
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    rows={3}
                    maxLength={2000}
                    className="rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-white/40"
                    style={inputStyle}
                  />
                </label>
              )}

              {props.consentLabel && (
                <label className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={consent}
                    onChange={(event) => setConsent(event.target.checked)}
                    className="mt-0.5 size-4"
                    style={{ accentColor: theme.accent }}
                  />
                  <span className="text-sm" style={labelStyle}>
                    {props.consentLabel}
                  </span>
                </label>
              )}

              {(codEnabled || providers.length > 1) && (
                <fieldset className="flex flex-col gap-3">
                  <legend className="text-sm" style={labelStyle}>
                    How would you like to pay?
                  </legend>

                  <div className="flex flex-col gap-2">
                    {codEnabled && (
                      <label
                        className="flex cursor-pointer items-center gap-3 rounded-lg border px-4 py-3"
                        style={{
                          borderColor:
                            paymentMethod === "cod" ? theme.accent : theme.border,
                          backgroundColor: theme.surface,
                        }}
                      >
                        <input
                          type="radio"
                          name="payment-method"
                          value="cod"
                          checked={paymentMethod === "cod"}
                          onChange={() => setPaymentMethod("cod")}
                          className="size-4"
                          style={{ accentColor: theme.accent }}
                        />
                        <span
                          className="text-sm"
                          style={{ color: theme.textPrimary }}
                        >
                          Cash on delivery
                          <span
                            className="ml-2 text-xs"
                            style={{ color: theme.textMuted }}
                          >
                            pay when it arrives
                          </span>
                        </span>
                      </label>
                    )}

                    {providers.map((option) => (
                      <label
                        key={option.key}
                        className="flex cursor-pointer items-center gap-3 rounded-lg border px-4 py-3"
                        style={{
                          borderColor:
                            paymentMethod === "online" && provider === option.key
                              ? theme.accent
                              : theme.border,
                          backgroundColor: theme.surface,
                        }}
                      >
                        <input
                          type="radio"
                          name="payment-provider"
                          value={option.key}
                          checked={
                            paymentMethod === "online" && provider === option.key
                          }
                          onChange={() => {
                            setPaymentMethod("online")
                            setProvider(option.key)
                          }}
                          className="size-4"
                          style={{ accentColor: theme.accent }}
                        />
                        <span
                          className="text-sm"
                          style={{ color: theme.textPrimary }}
                        >
                          {option.label}
                          {option.isTest && (
                            <span
                              className="ml-2 text-xs"
                              style={{ color: theme.textMuted }}
                            >
                              test — no money is taken
                            </span>
                          )}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}

              {error && (
                <p role="alert" className="text-sm text-red-400">
                  {error}
                </p>
              )}

              <button
                type="submit"
                // A product sold as options has none chosen by default, and the
                // server refuses an order without one. Disabling the button says
                // so before the shopper fills in the form and finds out.
                disabled={status === "submitting" || (hasVariants && !chosenVariant)}
                className="mt-1 inline-flex h-12 items-center justify-center rounded-lg px-7 text-sm font-semibold transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 disabled:opacity-60"
                style={{ backgroundColor: theme.accent, color: theme.accentText }}
              >
                {status === "submitting"
                  ? isCod
                    ? "Placing order…"
                    : "Starting…"
                  : props.buttonLabel}
              </button>

              <p className="text-xs" style={{ color: theme.textMuted }}>
                {isCod
                  ? "Pay the remaining amount in cash when your order arrives."
                  : "You will be taken to a payment page to finish the order."}
              </p>
            </form>
          )}
        </div>
      </div>
    </SectionShell>
  )
}
