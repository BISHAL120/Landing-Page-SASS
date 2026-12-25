"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { HugeiconsIcon } from "@hugeicons/react"
import { Store01Icon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import type { PublicPlan } from "@/lib/plans/public"
import { PLATFORM_DOMAIN, formatPrice } from "@/lib/stores/schema"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"
import {
  checkSlugAvailability,
  createWorkspace,
  type SlugAvailability,
} from "@/lib/workspaces/actions"
import {
  createWorkspaceSchema,
  suggestSlug,
  type CreateWorkspaceValues,
} from "@/lib/workspaces/schema"

// Shown beside the field, so it has to be the domain the store is actually
// published on - not a copy of it.
const SLUG_DOMAIN = PLATFORM_DOMAIN

const CreateWorkspace = ({
  workspaceCount = 0,
  canCreate = true,
  maxWorkspaces = null,
  upgradeSlug = null,
  plans = [],
  initialPlanKey = "FREE",
  initialInterval = "MONTHLY",
}: {
  workspaceCount?: number
  /** False when the account has already used its plan's workspace allowance. */
  canCreate?: boolean
  /** Null means unlimited. */
  maxWorkspaces?: number | null
  /** A workspace to reach billing from, when the limit is reached. */
  upgradeSlug?: string | null
  /** The published catalogue. Empty hides the plan step rather than showing none. */
  plans?: PublicPlan[]
  /** Preselected from the pricing page, through sign-up. */
  initialPlanKey?: string
  initialInterval?: "MONTHLY" | "YEARLY"
}) => {
  const router = useRouter()
  const [serverError, setServerError] = useState<string | null>(null)
  const [slugEdited, setSlugEdited] = useState(false)
  // Last completed check, tagged with the slug it answered. "idle" and
  // "checking" are derived from the current input instead of being written back
  // to state by the effect.
  const [checked, setChecked] = useState<{
    slug: string
    result: SlugAvailability
  } | null>(null)

  const {
    register,
    control,
    handleSubmit,
    setValue,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<CreateWorkspaceValues>({
    resolver: zodResolver(createWorkspaceSchema),
    defaultValues: {
      name: "",
      slug: "",
      planKey: initialPlanKey,
      interval: initialInterval,
    },
  })

  const name = useWatch({ control, name: "name" })
  const slug = useWatch({ control, name: "slug" })
  const planKey = useWatch({ control, name: "planKey" })
  const interval = useWatch({ control, name: "interval" })

  const availability: "idle" | "checking" | SlugAvailability =
    !slug || slug.length < 3
      ? "idle"
      : checked && checked.slug === slug
        ? checked.result
        : "checking"

  const selectedPlan = plans.find((plan) => plan.key === planKey) ?? null
  const selectedIsYearly = interval === "YEARLY" && selectedPlan?.yearlyMinor !== null
  const selectedAmountMinor = selectedPlan
    ? selectedIsYearly
      ? (selectedPlan.yearlyMinor as number)
      : selectedPlan.monthlyMinor
    : 0

  // Follow the name until the user takes over the slug field. After that the
  // suggestion would fight them for control of the input.
  useEffect(() => {
    if (!slugEdited) {
      setValue("slug", suggestSlug(name), { shouldValidate: false })
    }
  }, [name, slugEdited, setValue])

  // The latest slug, for comparing when an availability request resolves. The
  // previous guard only checked that the state was still "checking", which is
  // also true for the *next* slug's request — so a slow answer for "abc" could
  // overwrite the status for "abcd".
  const latestSlug = useRef(slug)

  useEffect(() => {
    latestSlug.current = slug
  }, [slug])

  // Debounced so typing does not fire a request per keystroke.
  useEffect(() => {
    if (!slug || slug.length < 3) {
      return
    }

    const timer = setTimeout(async () => {
      const requested = slug
      const result = await checkSlugAvailability(requested)

      // Only apply a result that is still for the slug on screen.
      if (latestSlug.current === requested) {
        setChecked({ slug: requested, result })
      }
    }, 400)

    return () => {
      clearTimeout(timer)
      // Drop the previous slug's answer so returning to it starts a fresh check
      // instead of rendering a stale availability.
      setChecked(null)
    }
  }, [slug])

  const onSubmit = async (values: CreateWorkspaceValues) => {
    setServerError(null)

    const result = await createWorkspace(values)

    if (!result.ok) {
      if (result.field) {
        setError(result.field, { message: result.error })
      } else {
        setServerError(result.error)
      }
      return
    }

    router.push(`/dashboard/${result.slug}`)
  }

  if (!canCreate) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10">
        <div
          aria-hidden
          className="pointer-events-none absolute top-[62%] left-1/2 h-[520px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[#FF5C00]/25 blur-[110px]"
        />

        <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)] sm:p-10">
          <div className="mb-8 flex flex-col items-center text-center">
            <div className="mb-6 flex size-14 items-center justify-center rounded-full border border-[#FF5C00]/40 bg-[#FF5C00]/10">
              <HugeiconsIcon
                icon={Store01Icon}
                className="size-6 text-[#FF5C00]"
              />
            </div>
            <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
              Workspace limit reached
            </h1>
            <p className="mt-1.5 text-sm text-white/50">
              Your plan includes{" "}
              {maxWorkspaces === null ? "unlimited" : maxWorkspaces} workspace
              {maxWorkspaces === 1 ? "" : "s"}. Upgrade your plan to add more.
            </p>
          </div>

          <div className="flex flex-col gap-3">
            {upgradeSlug && (
              <Button
                asChild
                className="h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A]"
              >
                <Link href={`/billing/${upgradeSlug}`}>
                  See plans and billing
                </Link>
              </Button>
            )}

            <Button
              asChild
              variant="outline"
              className="h-10 w-full rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
            >
              <Link href="/dashboard">Back to your dashboard</Link>
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10">
      <div
        aria-hidden
        className="pointer-events-none absolute top-[62%] left-1/2 h-[520px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[#FF5C00]/25 blur-[110px]"
      />

      <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)] sm:p-10">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-6 flex size-14 items-center justify-center rounded-full border border-[#FF5C00]/40 bg-[#FF5C00]/10">
            <HugeiconsIcon
              icon={Store01Icon}
              className="size-6 text-[#FF5C00]"
            />
          </div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            {workspaceCount > 0
              ? "Create another workspace"
              : "Name your workspace"}
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            Your workspace holds your stores, team and BDT billing — built for
            Bangladeshi sellers.
          </p>
        </div>

        <form
          onSubmit={handleSubmit(onSubmit)}
          noValidate
          className="flex flex-col gap-5"
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="name" className="text-white">
              Workspace name
            </Label>
            <Input
              id="name"
              type="text"
              placeholder="Dhaka Threads"
              autoComplete="organization"
              autoFocus
              aria-invalid={Boolean(errors.name)}
              className="h-11 rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/50 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
              {...register("name")}
            />
            {errors.name && (
              <p role="alert" className="text-sm text-red-400">
                {errors.name.message}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="slug" className="text-white">
              Web address
            </Label>
            <div className="flex items-center overflow-hidden rounded-lg border border-white/15 bg-white/[0.03] focus-within:border-[#FF5C00] focus-within:ring-3 focus-within:ring-[#FF5C00]/30">
              <input
                id="slug"
                type="text"
                inputMode="url"
                placeholder="acme-goods"
                aria-invalid={Boolean(errors.slug)}
                className="h-11 min-w-0 flex-1 bg-transparent px-3 text-white outline-none placeholder:text-white/50"
                {...register("slug", {
                  onChange: () => setSlugEdited(true),
                })}
              />
              <span className="shrink-0 pr-3 text-sm text-white/55">
                .{SLUG_DOMAIN}
              </span>
            </div>

            {/* Reserve the line so the layout does not jump as status changes. */}
            <p className="min-h-5 text-sm" role="status">
              {errors.slug ? (
                <span className="text-red-400">{errors.slug.message}</span>
              ) : availability === "checking" ? (
                <span className="text-white/55">Checking availability…</span>
              ) : availability === "available" ? (
                <span className="text-emerald-400">Available</span>
              ) : availability === "taken" ? (
                <span className="text-red-400">Already taken</span>
              ) : availability === "invalid" ? (
                <span className="text-red-400">
                  Use lowercase letters, numbers and hyphens
                </span>
              ) : availability === "unknown" ? (
                <span className="text-white/55">
                  Could not check availability. You can still try.
                </span>
              ) : null}
            </p>
          </div>

          {/* The plan step. Preselected from the pricing page when the visitor
              came that way, and changeable here — this is the last screen
              before the workspace exists, so it is the last honest place to
              change your mind about what it runs on. */}
          {plans.length > 0 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm text-white">Plan</legend>

              <div className="mt-1 flex flex-col gap-2">
                {plans.map((plan) => {
                  const yearly = plan.yearlyMinor !== null && interval === "YEARLY"
                  const amountMinor = yearly
                    ? (plan.yearlyMinor as number)
                    : plan.monthlyMinor
                  const selected = planKey === plan.key

                  return (
                    <button
                      key={plan.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setValue("planKey", plan.key, { shouldValidate: false })
                        // A plan with no yearly price cannot be bought yearly.
                        if (plan.yearlyMinor === null) {
                          setValue("interval", "MONTHLY", { shouldValidate: false })
                        }
                      }}
                      className={cn(
                        "flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]",
                        selected
                          ? "border-[#FF5C00] bg-[#FF5C00]/10"
                          : "border-white/15 bg-white/[0.03] hover:border-white/25"
                      )}
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-2 text-sm font-medium text-white">
                          {plan.name}
                          {plan.highlighted ? (
                            <span className="rounded-full bg-[#FF5C00] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                              Popular
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-white/55">
                          {plan.description}
                        </span>
                      </span>

                      <span className="shrink-0 text-right">
                        <span className="block text-sm font-semibold text-white">
                          {formatPrice(amountMinor, plan.currency).replace(/\.00$/, "")}
                        </span>
                        <span className="block text-[11px] text-white/55">
                          {amountMinor === 0 ? "free" : yearly ? "/ year" : "/ month"}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>

              {selectedPlan && selectedAmountMinor > 0 && (
                <p className="mt-1 text-xs leading-relaxed text-white/55">
                  Starts with a 14-day free trial. The first invoice for{" "}
                  {formatPrice(selectedAmountMinor, selectedPlan.currency).replace(
                    /\.00$/,
                    ""
                  )}{" "}
                  is due when it ends, and you can change plan before then.
                </p>
              )}
            </fieldset>
          )}

          {serverError && (
            <p role="alert" className="text-sm text-red-400">
              {serverError}
            </p>
          )}

          <Button
            type="submit"
            disabled={isSubmitting || availability === "taken"}
            className="mt-2 h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {isSubmitting ? "Creating…" : "Create Workspace"}
          </Button>
        </form>

        <p className="mt-6 text-center text-xs text-white/55">
          {maxWorkspaces === null
            ? "Your plan includes unlimited workspaces."
            : `Your plan includes ${maxWorkspaces} workspace${
                maxWorkspaces === 1 ? "" : "s"
              }.`}
        </p>
      </div>
    </div>
  )
}

export default CreateWorkspace
