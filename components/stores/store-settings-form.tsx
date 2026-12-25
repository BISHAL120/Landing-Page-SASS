"use client"

import { useState, useTransition } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  COD_ADVANCE_TYPES,
  COD_ADVANCE_TYPE_LABELS,
} from "@/lib/commerce/cod"
import { saveStoreSettings } from "@/lib/stores/actions"
import { emptyToNull, type StoreSettingsValues } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

/**
 * The store's public-facing details.
 *
 * These fill the storefront's footer contact block and the page's metadata, so
 * they are the parts of a store that a shopper can see but the page editor does
 * not own.
 */
export function StoreSettingsForm({
  workspaceSlug,
  storeId,
  defaultValues,
}: {
  workspaceSlug: string
  storeId: string
  defaultValues: StoreSettingsValues
}) {
  const [values, setValues] = useState<StoreSettingsValues>(defaultValues)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  function set<K extends keyof StoreSettingsValues>(
    key: K,
    value: StoreSettingsValues[K]
  ) {
    setValues((current) => ({ ...current, [key]: value }))
  }

  function save() {
    startTransition(async () => {
      const result = await saveStoreSettings({ workspaceSlug, storeId, values })

      setMessage(
        result.ok
          ? { ok: true, text: "Settings saved." }
          : { ok: false, text: result.error }
      )
    })
  }

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <div className="grid gap-2">
        <Label htmlFor="tagline">Tagline</Label>
        <Input
          id="tagline"
          value={values.tagline ?? ""}
          onChange={(event) => set("tagline", event.target.value)}
          placeholder="A short line under your store name"
        />
      </div>

      <div className="grid gap-2">
        <Label htmlFor="description">Description</Label>
        <Textarea
          id="description"
          value={values.description ?? ""}
          onChange={(event) => set("description", event.target.value)}
          placeholder="What this store sells, in your own words"
          rows={4}
        />
      </div>

      <div className="grid gap-2">
        <Label htmlFor="contact-email">Contact email</Label>
        <Input
          id="contact-email"
          type="email"
          value={values.contactEmail ?? ""}
          onChange={(event) => set("contactEmail", event.target.value)}
          placeholder="you@example.com"
        />
        <p className="text-xs text-white/40">
          Shown to shoppers on your storefront and on their order page.
        </p>
      </div>

      <div className="grid gap-2">
        <Label htmlFor="support-url">Support URL</Label>
        <Input
          id="support-url"
          value={values.supportUrl ?? ""}
          onChange={(event) => set("supportUrl", event.target.value)}
          placeholder="https://example.com/help"
        />
      </div>

      <div className="grid gap-2">
        <Label htmlFor="whatsapp-number">WhatsApp number</Label>
        <Input
          id="whatsapp-number"
          type="tel"
          value={values.whatsappNumber ?? ""}
          onChange={(event) => set("whatsappNumber", event.target.value)}
          placeholder="+8801XXXXXXXXX"
          maxLength={40}
        />
        <p className="text-xs text-white/40">
          Adds WhatsApp buttons to your storefront and product page. Bangladeshi
          mobile number, e.g. 01XXXXXXXXX.
        </p>
      </div>

      <div className="grid gap-2">
        <Label htmlFor="duplicate-window">Duplicate-order warning window (minutes)</Label>
        <Input
          id="duplicate-window"
          type="number"
          min={1}
          max={44640}
          value={values.duplicateWindowMinutes ?? 60}
          onChange={(event) =>
            set("duplicateWindowMinutes", Number(event.target.value))
          }
        />
        <p className="text-xs text-white/40">
          Warns when the same phone orders the same amount or product from this
          store within this many minutes. It warns only &mdash; checkout is never
          blocked by a duplicate.
        </p>
      </div>

      <div className="grid gap-2">
        <Label htmlFor="seo-title">SEO title</Label>
        <Input
          id="seo-title"
          value={values.seoTitle ?? ""}
          onChange={(event) => set("seoTitle", event.target.value)}
          placeholder="Falls back to your store name"
        />
      </div>

      <div className="grid gap-2">
        <Label htmlFor="seo-description">SEO description</Label>
        <Textarea
          id="seo-description"
          value={values.seoDescription ?? ""}
          onChange={(event) => set("seoDescription", event.target.value)}
          placeholder="Falls back to your tagline"
          rows={3}
        />
      </div>

      <div className="grid gap-2">
        <Label htmlFor="consent-mode">Visitor consent</Label>
        <select
          id="consent-mode"
          value={values.analyticsConsentMode}
          onChange={(event) =>
            set(
              "analyticsConsentMode",
              event.target.value as "OPTIONAL" | "REQUIRED"
            )
          }
          className="h-10 rounded-lg border border-white/10 bg-white/[0.02] px-3 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
        >
          <option value="OPTIONAL">
            Optional — measure everyone, record their choice
          </option>
          <option value="REQUIRED">
            Required — ask first, record nothing without consent
          </option>
        </select>
        <p className="text-xs text-white/40">
          Required shows a consent banner on your storefront and stops analytics
          and ad tracking for visitors who do not accept. Choose it only where the
          law requires opt-in.
        </p>
      </div>

      <div className="flex flex-col gap-4 rounded-xl border border-white/10 bg-white/[0.02] p-4">
        <div>
          <h2 className="text-sm font-medium text-white">
            Delivery &amp; cash on delivery
          </h2>
          <p className="mt-1 text-xs text-white/40">
            Charges are in Bangladeshi Taka. Cash on delivery orders are created
            pending confirmation and stay due in full until any advance is
            verified.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="delivery-inside-dhaka">Inside Dhaka charge (৳)</Label>
            <Input
              id="delivery-inside-dhaka"
              type="number"
              min={0}
              step="1"
              value={values.deliveryInsideDhaka}
              onChange={(event) =>
                set("deliveryInsideDhaka", Number(event.target.value) || 0)
              }
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="delivery-outside-dhaka">
              Outside Dhaka charge (৳)
            </Label>
            <Input
              id="delivery-outside-dhaka"
              type="number"
              min={0}
              step="1"
              value={values.deliveryOutsideDhaka}
              onChange={(event) =>
                set("deliveryOutsideDhaka", Number(event.target.value) || 0)
              }
            />
          </div>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="free-delivery-threshold">
            Free delivery threshold (৳)
          </Label>
          <Input
            id="free-delivery-threshold"
            type="number"
            min={0}
            step="1"
            value={values.freeDeliveryThreshold ?? ""}
            onChange={(event) =>
              set(
                "freeDeliveryThreshold",
                emptyToNull(event.target.value)
              )
            }
            placeholder="Leave empty to always charge delivery"
          />
        </div>

        <label className="flex items-center gap-2.5 text-sm text-white/80">
          <input
            type="checkbox"
            checked={values.codEnabled}
            onChange={(event) => set("codEnabled", event.target.checked)}
            className="size-4 accent-[#FF5C00]"
          />
          Enable cash on delivery at checkout
        </label>

        {values.codEnabled && (
          <>
            <div className="grid gap-2">
              <Label htmlFor="cod-advance-type">Advance payment</Label>
              <select
                id="cod-advance-type"
                value={values.codAdvanceType}
                onChange={(event) =>
                  set(
                    "codAdvanceType",
                    event.target.value as StoreSettingsValues["codAdvanceType"]
                  )
                }
                className="h-10 rounded-lg border border-white/10 bg-white/[0.02] px-3 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
              >
                {COD_ADVANCE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {COD_ADVANCE_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>

            {values.codAdvanceType === "FIXED" && (
              <div className="grid gap-2">
                <Label htmlFor="cod-advance-fixed">Fixed advance (৳)</Label>
                <Input
                  id="cod-advance-fixed"
                  type="number"
                  min={0}
                  step="1"
                  value={values.codAdvanceFixed ?? ""}
                  onChange={(event) =>
                    set("codAdvanceFixed", emptyToNull(event.target.value))
                  }
                />
              </div>
            )}

            {values.codAdvanceType === "PERCENT" && (
              <div className="grid gap-2">
                <Label htmlFor="cod-advance-percent">Advance percent</Label>
                <Input
                  id="cod-advance-percent"
                  type="number"
                  min={0}
                  max={100}
                  step="1"
                  value={values.codAdvancePercent}
                  onChange={(event) =>
                    set("codAdvancePercent", Number(event.target.value) || 0)
                  }
                />
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="cod-bkash">bKash personal number</Label>
                <Input
                  id="cod-bkash"
                  value={values.codBkashNumber ?? ""}
                  onChange={(event) =>
                    set("codBkashNumber", event.target.value)
                  }
                  placeholder="01XXXXXXXXX"
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="cod-nagad">Nagad personal number</Label>
                <Input
                  id="cod-nagad"
                  value={values.codNagadNumber ?? ""}
                  onChange={(event) =>
                    set("codNagadNumber", event.target.value)
                  }
                  placeholder="01XXXXXXXXX"
                />
              </div>
            </div>
            <p className="text-xs text-white/40">
              Shown to shoppers who need to send an advance. Enter a Bangladeshi
              mobile number; leave empty to hide that option.
            </p>
          </>
        )}
      </div>

      {message && (
        <p className={cn("text-sm", message.ok ? "text-emerald-400" : "text-red-400")}>
          {message.text}
        </p>
      )}

      <div>
        <Button
          disabled={pending}
          onClick={save}
          className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save settings"}
        </Button>
      </div>
    </div>
  )
}
