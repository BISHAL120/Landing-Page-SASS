"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { HugeiconsIcon } from "@hugeicons/react"
import { Store01Icon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  checkSubdomainAvailability,
  createStore,
  type SubdomainAvailability,
} from "@/lib/stores/actions"
import {
  createStoreSchema,
  suggestSubdomain,
  PLATFORM_DOMAIN,
  SUPPORTED_CURRENCIES,
  type CreateStoreValues,
} from "@/lib/stores/schema"

const CreateStoreForm = ({
  workspaceId,
  workspaceSlug,
  remaining,
  limit,
}: {
  workspaceId: string
  workspaceSlug: string
  remaining: number | null
  limit: number | null
}) => {
  const router = useRouter()
  const [serverError, setServerError] = useState<string | null>(null)
  const [subdomainEdited, setSubdomainEdited] = useState(false)
  // Last completed check, tagged with the subdomain it answered. "idle" and
  // "checking" are derived from the current input instead of being written back
  // to state by the effect.
  const [checked, setChecked] = useState<{
    subdomain: string
    result: SubdomainAvailability
  } | null>(null)

  const {
    register,
    control,
    handleSubmit,
    setValue,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<CreateStoreValues>({
    resolver: zodResolver(createStoreSchema),
    defaultValues: { name: "", subdomain: "", currency: "BDT" },
  })

  const name = useWatch({ control, name: "name" })
  const subdomain = useWatch({ control, name: "subdomain" })

  const availability: "idle" | "checking" | SubdomainAvailability =
    !subdomain || subdomain.length < 3
      ? "idle"
      : checked && checked.subdomain === subdomain
        ? checked.result
        : "checking"

  // Follow the store name until the user takes over the subdomain field; after
  // that a suggestion would fight them for control of the input.
  useEffect(() => {
    if (!subdomainEdited) {
      setValue("subdomain", suggestSubdomain(name), { shouldValidate: false })
    }
  }, [name, subdomainEdited, setValue])

  // Debounced so typing does not fire a request per keystroke.
  useEffect(() => {
    if (!subdomain || subdomain.length < 3) {
      return
    }

    let cancelled = false

    const timer = setTimeout(async () => {
      const result = await checkSubdomainAvailability(subdomain)

      if (!cancelled) {
        setChecked({ subdomain, result })
      }
    }, 400)

    return () => {
      cancelled = true
      clearTimeout(timer)
      // Drop the previous subdomain's answer so returning to it starts a fresh
      // check instead of rendering a stale availability.
      setChecked(null)
    }
  }, [subdomain])

  const onSubmit = async (values: CreateStoreValues) => {
    setServerError(null)

    const result = await createStore(workspaceId, values)

    if (!result.ok) {
      if (result.field) {
        setError(result.field, { message: result.error })
      } else {
        setServerError(result.error)
      }
      return
    }

    router.push(`/dashboard/${workspaceSlug}/stores/${result.storeId}`)
  }

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      noValidate
      className="flex flex-col gap-6"
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor="name" className="text-white">
          Store name
        </Label>
        <Input
          id="name"
          type="text"
          placeholder="Sonic One"
          autoComplete="off"
          autoFocus
          aria-invalid={Boolean(errors.name)}
          className="h-11 rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/35 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
          {...register("name")}
        />
        {errors.name && (
          <p role="alert" className="text-sm text-red-400">
            {errors.name.message}
          </p>
        )}
        <p className="text-xs text-white/40">
          Shown to shoppers in the store header and browser tab.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="subdomain" className="text-white">
          Web address
        </Label>
        <div className="flex items-center overflow-hidden rounded-lg border border-white/15 bg-white/[0.03] focus-within:border-[#FF5C00] focus-within:ring-3 focus-within:ring-[#FF5C00]/30">
          <input
            id="subdomain"
            type="text"
            inputMode="url"
            placeholder="sonic-one"
            aria-invalid={Boolean(errors.subdomain)}
            className="h-11 min-w-0 flex-1 bg-transparent px-3 text-white outline-none placeholder:text-white/35"
            {...register("subdomain", {
              onChange: () => setSubdomainEdited(true),
            })}
          />
          <span className="shrink-0 pr-3 text-sm text-white/40">
            .{PLATFORM_DOMAIN}
          </span>
        </div>

        {/* Reserved line so the layout does not jump as status changes. */}
        <p className="min-h-5 text-sm" role="status">
          {errors.subdomain ? (
            <span className="text-red-400">{errors.subdomain.message}</span>
          ) : availability === "checking" ? (
            <span className="text-white/40">Checking availability…</span>
          ) : availability === "available" ? (
            <span className="text-emerald-400">Available</span>
          ) : availability === "taken" ? (
            <span className="text-red-400">Already taken</span>
          ) : availability === "reserved" ? (
            <span className="text-red-400">That web address is reserved</span>
          ) : availability === "unknown" ? (
            <span className="text-white/40">
              Could not check availability. You can still try.
            </span>
          ) : null}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="currency" className="text-white">
          Store currency
        </Label>
        <select
          id="currency"
          aria-invalid={Boolean(errors.currency)}
          className="h-11 rounded-lg border border-white/15 bg-[#161616] px-3 text-white outline-none focus:border-[#FF5C00] focus:ring-3 focus:ring-[#FF5C00]/30"
          {...register("currency")}
        >
          {SUPPORTED_CURRENCIES.map((option) => (
            <option key={option.code} value={option.code}>
              {option.label} ({option.symbol})
            </option>
          ))}
        </select>
        {errors.currency && (
          <p role="alert" className="text-sm text-red-400">
            {errors.currency.message}
          </p>
        )}
        <p className="text-xs text-white/40">
          Prices are set in this currency. It cannot be changed after orders
          exist.
        </p>
      </div>

      {serverError && (
        <p role="alert" className="text-sm text-red-400">
          {serverError}
        </p>
      )}

      <div className="flex flex-col gap-3">
        <Button
          type="submit"
          disabled={
            isSubmitting ||
            availability === "taken" ||
            availability === "reserved"
          }
          className="h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
        >
          {isSubmitting ? "Creating store…" : "Create Store"}
        </Button>

        <p className="text-center text-xs text-white/40">
          {limit === null ? (
            <>Unlimited stores on your plan.</>
          ) : (
            <>
              <HugeiconsIcon
                icon={Store01Icon}
                className="mr-1 inline size-3.5 align-[-2px]"
              />
              {remaining} of {limit} {limit === 1 ? "store" : "stores"}{" "}
              remaining on your plan.
            </>
          )}
        </p>
      </div>
    </form>
  )
}

export default CreateStoreForm
