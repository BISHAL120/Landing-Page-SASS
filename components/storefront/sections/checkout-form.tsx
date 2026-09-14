"use client"

import { useEffect, useRef, useState } from "react"

import { trackStorefrontEvent } from "@/lib/analytics/client"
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
  const [variantId, setVariantId] = useState<string | null>(null)
  const [status, setStatus] = useState<Status>("idle")
  const [error, setError] = useState<string | null>(null)

  const [providers, setProviders] = useState<ProviderOption[]>([])
  const [provider, setProvider] = useState<string | null>(null)

  /**
   * Which payment methods exist is a property of the deployment, not of the
   * page, so it cannot come from the section's own props: those are content the
   * merchant wrote and are frozen into the published revision. Fetched once on
   * mount from a public, cacheable endpoint.
   *
   * Failing to load it is not fatal. The order route falls back to the
   * deployment's default provider, so a shopper can still pay - they just do not
   * get to choose.
   */
  useEffect(() => {
    let cancelled = false

    const load = async () => {
      try {
        const response = await fetch("/api/v1/public/payment-providers")

        if (!response.ok) {
          return
        }

        const payload = (await response.json()) as { providers?: ProviderOption[] }
        const list = Array.isArray(payload.providers) ? payload.providers : []

        if (cancelled) {
          return
        }

        setProviders(list)
        // Pre-selected so the first method is a real answer rather than an
        // empty field a shopper has to notice.
        setProvider(list[0]?.key ?? null)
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

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault()

    if (status === "submitting") {
      return
    }

    if (!checkoutTracked.current) {
      checkoutTracked.current = true
      trackStorefrontEvent("INITIATE_CHECKOUT", window.location.pathname)
    }

    idempotencyKey.current ??= crypto.randomUUID()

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
            phone: props.askForPhone ? phone : "",
            notes: props.askForNotes ? notes : "",
          },
          consent: props.consentLabel ? { marketing: consent } : {},
          variantId: variantId ?? undefined,
          provider: provider ?? undefined,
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
      // handing over to the provider.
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
                  className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2"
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
                  className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2"
                  style={inputStyle}
                />
              </label>

              {props.askForPhone && (
                <label className="flex flex-col gap-2">
                  <span className="text-sm" style={labelStyle}>
                    Phone number
                  </span>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                    autoComplete="tel"
                    maxLength={40}
                    className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2"
                    style={inputStyle}
                  />
                </label>
              )}

              <label className="flex flex-col gap-2">
                <span className="text-sm" style={labelStyle}>
                  Quantity
                </span>
                <select
                  value={quantity}
                  onChange={(event) => setQuantity(Number(event.target.value))}
                  className="h-11 rounded-lg border px-3 text-sm outline-none focus:ring-2"
                  style={inputStyle}
                >
                  {CHECKOUT_QUANTITIES.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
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
                    className="rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2"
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

              {providers.length > 1 && (
                <fieldset className="flex flex-col gap-3">
                  <legend className="text-sm" style={labelStyle}>
                    How would you like to pay?
                  </legend>

                  <div className="flex flex-col gap-2">
                    {providers.map((option) => (
                      <label
                        key={option.key}
                        className="flex cursor-pointer items-center gap-3 rounded-lg border px-4 py-3"
                        style={{
                          borderColor:
                            provider === option.key ? theme.accent : theme.border,
                          backgroundColor: theme.surface,
                        }}
                      >
                        <input
                          type="radio"
                          name="payment-provider"
                          value={option.key}
                          checked={provider === option.key}
                          onChange={() => setProvider(option.key)}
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
                className="mt-1 inline-flex h-12 items-center justify-center rounded-lg px-7 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-60"
                style={{ backgroundColor: theme.accent, color: theme.accentText }}
              >
                {status === "submitting" ? "Starting…" : props.buttonLabel}
              </button>

              <p className="text-xs" style={{ color: theme.textMuted }}>
                You will be taken to a payment page to finish the order.
              </p>
            </form>
          )}
        </div>
      </div>
    </SectionShell>
  )
}
