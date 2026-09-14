"use client"

import { useState, useTransition } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { saveStoreSettings } from "@/lib/stores/actions"
import type { StoreSettingsValues } from "@/lib/stores/schema"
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
