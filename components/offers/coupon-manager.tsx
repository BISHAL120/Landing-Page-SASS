"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { formatDateTime } from "@/lib/format"
import {
  deleteCoupon,
  saveCoupon,
  toggleCouponActive,
} from "@/lib/offers/actions"
import type { CouponRow } from "@/lib/offers/types"
import { isoToDhakaLocal } from "@/lib/offers/time"
import { emptyToNull, formatPrice, toMajorUnits } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

type FormState = {
  code: string
  discountType: "PERCENT" | "FIXED"
  percentOff: string
  amountOff: string
  minOrder: string
  maxDiscount: string
  maxRedemptions: string
  perPhoneLimit: string
  expiresAt: string
  isActive: boolean
}

const EMPTY_FORM: FormState = {
  code: "",
  discountType: "PERCENT",
  percentOff: "10",
  amountOff: "",
  minOrder: "",
  maxDiscount: "",
  maxRedemptions: "",
  perPhoneLimit: "1",
  expiresAt: "",
  isActive: true,
}

function formFromCoupon(coupon: CouponRow): FormState {
  return {
    code: coupon.code,
    discountType: coupon.discount_type,
    percentOff: coupon.percent_off === null ? "" : String(coupon.percent_off),
    amountOff:
      coupon.amount_off_minor === null
        ? ""
        : String(toMajorUnits(coupon.amount_off_minor)),
    minOrder: String(toMajorUnits(coupon.min_order_minor)),
    maxDiscount:
      coupon.max_discount_minor === null
        ? ""
        : String(toMajorUnits(coupon.max_discount_minor)),
    maxRedemptions:
      coupon.max_redemptions === null ? "" : String(coupon.max_redemptions),
    perPhoneLimit: String(coupon.per_phone_limit),
    expiresAt: isoToDhakaLocal(coupon.expires_at),
    isActive: coupon.is_active,
  }
}

function discountLabel(coupon: CouponRow): string {
  if (coupon.discount_type === "PERCENT") {
    const cap = coupon.max_discount_minor
      ? ` (max ${formatPrice(coupon.max_discount_minor, "BDT")})`
      : ""

    return `${coupon.percent_off}% off${cap}`
  }

  return `${formatPrice(coupon.amount_off_minor ?? 0, "BDT")} off`
}

export function CouponManager({
  workspaceSlug,
  storeId,
  coupons,
}: {
  workspaceSlug: string
  storeId: string
  coupons: CouponRow[]
}) {
  const router = useRouter()
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null
  )
  const [pending, startTransition] = useTransition()

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  function reset() {
    setEditingId(null)
    setForm(EMPTY_FORM)
  }

  function submit() {
    startTransition(async () => {
      const result = await saveCoupon({
        workspaceSlug,
        storeId,
        couponId: editingId,
        values: {
          code: form.code,
          discountType: form.discountType,
          percentOff:
            form.discountType === "PERCENT"
              ? emptyToNull(form.percentOff)
              : null,
          amountOff:
            form.discountType === "FIXED" ? emptyToNull(form.amountOff) : null,
          minOrder: emptyToNull(form.minOrder),
          maxDiscount:
            form.discountType === "PERCENT"
              ? emptyToNull(form.maxDiscount)
              : null,
          maxRedemptions: emptyToNull(form.maxRedemptions),
          perPhoneLimit: emptyToNull(form.perPhoneLimit) ?? 1,
          expiresAt: form.expiresAt,
          isActive: form.isActive,
        },
      })

      if (!result.ok) {
        setMessage({ ok: false, text: result.error })
        return
      }

      setMessage({
        ok: true,
        text: editingId ? "Coupon updated." : "Coupon created.",
      })
      reset()
      router.refresh()
    })
  }

  function toggle(coupon: CouponRow) {
    startTransition(async () => {
      const result = await toggleCouponActive({
        workspaceSlug,
        storeId,
        couponId: coupon.id,
        isActive: !coupon.is_active,
      })

      setMessage(
        result.ok
          ? { ok: true, text: "Coupon updated." }
          : { ok: false, text: result.error }
      )
      router.refresh()
    })
  }

  function remove(coupon: CouponRow) {
    startTransition(async () => {
      const result = await deleteCoupon({
        workspaceSlug,
        storeId,
        couponId: coupon.id,
      })

      setMessage(
        result.ok
          ? { ok: true, text: "Coupon deleted." }
          : { ok: false, text: result.error }
      )
      if (result.ok && editingId === coupon.id) {
        reset()
      }
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="grid gap-5 rounded-xl border border-white/10 bg-[#121212] p-5">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-sm font-medium tracking-wide text-white/60 uppercase">
            {editingId ? "Edit coupon" : "New coupon"}
          </h2>
          {editingId && (
            <button
              type="button"
              onClick={reset}
              className="text-xs text-white/45 hover:text-white"
            >
              Cancel edit
            </button>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="coupon-code">Code</Label>
            <Input
              id="coupon-code"
              value={form.code}
              onChange={(event) => set("code", event.target.value)}
              placeholder="EID10"
              maxLength={32}
              autoCapitalize="characters"
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="coupon-type">Discount type</Label>
            <select
              id="coupon-type"
              value={form.discountType}
              onChange={(event) =>
                set("discountType", event.target.value as "PERCENT" | "FIXED")
              }
              className="h-10 rounded-lg border border-white/10 bg-white/[0.02] px-3 text-sm text-white focus:border-[#FF5C00]/50 focus:outline-none"
            >
              <option value="PERCENT">Percent off</option>
              <option value="FIXED">Fixed BDT off</option>
            </select>
          </div>

          {form.discountType === "PERCENT" ? (
            <>
              <div className="grid gap-2">
                <Label htmlFor="coupon-percent">Percent off (1–100)</Label>
                <Input
                  id="coupon-percent"
                  type="number"
                  min={1}
                  max={100}
                  value={form.percentOff}
                  onChange={(event) => set("percentOff", event.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="coupon-cap">Maximum discount in BDT</Label>
                <Input
                  id="coupon-cap"
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.maxDiscount}
                  onChange={(event) => set("maxDiscount", event.target.value)}
                  placeholder="Optional"
                />
              </div>
            </>
          ) : (
            <div className="grid gap-2">
              <Label htmlFor="coupon-amount">Discount in BDT</Label>
              <Input
                id="coupon-amount"
                type="number"
                min={0}
                step="0.01"
                value={form.amountOff}
                onChange={(event) => set("amountOff", event.target.value)}
              />
            </div>
          )}

          <div className="grid gap-2">
            <Label htmlFor="coupon-min-order">Minimum order in BDT</Label>
            <Input
              id="coupon-min-order"
              type="number"
              min={0}
              step="0.01"
              value={form.minOrder}
              onChange={(event) => set("minOrder", event.target.value)}
              placeholder="Optional"
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="coupon-max-redemptions">Total usage limit</Label>
            <Input
              id="coupon-max-redemptions"
              type="number"
              min={1}
              value={form.maxRedemptions}
              onChange={(event) => set("maxRedemptions", event.target.value)}
              placeholder="Unlimited"
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="coupon-per-phone">Uses per phone number</Label>
            <Input
              id="coupon-per-phone"
              type="number"
              min={1}
              value={form.perPhoneLimit}
              onChange={(event) => set("perPhoneLimit", event.target.value)}
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="coupon-expires">Expires at (Asia/Dhaka)</Label>
            <Input
              id="coupon-expires"
              type="datetime-local"
              value={form.expiresAt}
              onChange={(event) => set("expiresAt", event.target.value)}
            />
          </div>

          <label className="flex items-center gap-2 self-end pb-2 text-sm text-white/75">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(event) => set("isActive", event.target.checked)}
              className="size-4 accent-[#FF5C00]"
            />
            Active
          </label>
        </div>

        {message && (
          <p
            className={cn(
              "text-sm",
              message.ok ? "text-emerald-400" : "text-red-400"
            )}
          >
            {message.text}
          </p>
        )}

        <div>
          <Button
            type="button"
            disabled={pending}
            onClick={submit}
            className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] disabled:opacity-60"
          >
            {pending ? "Saving…" : editingId ? "Save changes" : "Create coupon"}
          </Button>
        </div>
      </div>

      {coupons.length === 0 ? (
        <p className="rounded-xl border border-dashed border-white/15 px-6 py-10 text-center text-sm text-white/45">
          No coupons yet. Create one above to let shoppers apply a code at
          checkout.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {coupons.map((coupon) => (
            <li
              key={coupon.id}
              className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold text-white">
                    {coupon.code}
                  </span>
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-wide uppercase",
                      coupon.is_active
                        ? "border-emerald-500/40 text-emerald-300"
                        : "border-white/15 text-white/40"
                    )}
                  >
                    {coupon.is_active ? "Active" : "Paused"}
                  </span>
                </p>
                <p className="mt-1 text-sm text-white/80">
                  {discountLabel(coupon)}
                </p>
                <p className="mt-0.5 text-xs text-white/45">
                  Min order {formatPrice(coupon.min_order_minor, "BDT")} ·{" "}
                  {coupon.redemption_count}
                  {coupon.max_redemptions !== null
                    ? ` / ${coupon.max_redemptions}`
                    : ""}{" "}
                  used · {coupon.per_phone_limit} per phone
                  {coupon.expires_at
                    ? ` · expires ${formatDateTime(coupon.expires_at)}`
                    : " · no expiry"}
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    setEditingId(coupon.id)
                    setForm(formFromCoupon(coupon))
                    setMessage(null)
                  }}
                  className="h-8 rounded-lg border-white/15 bg-transparent px-3 text-xs text-white/80 hover:bg-white/5 hover:text-white"
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => toggle(coupon)}
                  className="h-8 rounded-lg border-white/15 bg-transparent px-3 text-xs text-white/80 hover:bg-white/5 hover:text-white"
                >
                  {coupon.is_active ? "Pause" : "Activate"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => remove(coupon)}
                  className="h-8 rounded-lg border-red-500/30 bg-transparent px-3 text-xs text-red-300 hover:bg-red-500/10"
                >
                  Delete
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
