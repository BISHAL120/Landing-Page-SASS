"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Controller, useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { HugeiconsIcon } from "@hugeicons/react"
import { EyeIcon, EyeOffIcon, LockIcon } from "@hugeicons/core-free-icons"

import { BrandLogo } from "@/components/brand"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { signIn } from "@/lib/auth/actions"
import { signInSchema, type SignInValues } from "@/lib/auth/schema"

const Login = ({
  initialError = null,
  redirectTo = "/onboarding",
}: {
  initialError?: string | null
  redirectTo?: string
}) => {
  const router = useRouter()
  const [showPassword, setShowPassword] = useState(false)
  const [serverError, setServerError] = useState<string | null>(initialError)

  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignInValues>({
    resolver: zodResolver(signInSchema),
    defaultValues: {
      email: "",
      password: "",
      rememberMe: false,
    },
  })

  const onSubmit = async (values: SignInValues) => {
    setServerError(null)

    const result = await signIn(values)

    if (!result.ok) {
      setServerError(result.error)
      return
    }

    router.push(
      result.requiresMfa
        ? `/two-factor-authentication?next=${encodeURIComponent(redirectTo)}`
        : redirectTo
    )
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-4 py-10">
      {/* Soft warm glow rising from behind the bottom of the card */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-[62%] left-1/2 h-[520px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[#FF5C00]/25 blur-[110px]"
      />

      <div className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#161616] p-8 shadow-[0_20px_60px_rgba(0,0,0,0.5)] sm:p-10">
        <BrandLogo height={36} className="mb-6" />

        <div className="mb-8">
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-white">
            Welcome back
          </h1>
          <p className="mt-1.5 text-sm text-white/50">
            Sign in to manage your storefront.
          </p>
        </div>

        <form
          onSubmit={handleSubmit(onSubmit)}
          noValidate
          className="flex flex-col gap-5"
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="email" className="text-white">
              Email address
            </Label>
            <Input
              id="email"
              type="email"
              placeholder="you@example.com"
              autoComplete="email"
              aria-invalid={Boolean(errors.email)}
              className="h-11 rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/50 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30"
              {...register("email")}
            />
            {errors.email && (
              <p role="alert" className="text-sm text-red-400">
                {errors.email.message}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="password" className="text-white">
              Password
            </Label>
            <div className="relative">
              <Input
                id="password"
                type={showPassword ? "text" : "password"}
                placeholder="••••••••"
                autoComplete="current-password"
                aria-invalid={Boolean(errors.password)}
                className="h-11 rounded-lg border-white/15 bg-white/[0.03] pr-11 tracking-[0.2em] text-white placeholder:text-base placeholder:tracking-[0.2em] placeholder:text-white/50 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/30 md:text-base md:placeholder:text-base"
                {...register("password")}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-white/55 transition-colors hover:text-white/80 focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-[#FF5C00]"
              >
                <HugeiconsIcon
                  icon={showPassword ? EyeOffIcon : EyeIcon}
                  className="size-4"
                />
              </button>
            </div>
            {errors.password && (
              <p role="alert" className="text-sm text-red-400">
                {errors.password.message}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between">
            <label className="flex cursor-pointer items-center gap-2.5">
              <Controller
                control={control}
                name="rememberMe"
                render={({ field }) => (
                  <Checkbox
                    id="remember-me"
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    className="data-checked:border-[#FF5C00] data-checked:bg-[#FF5C00]"
                  />
                )}
              />
              <span className="text-sm text-white/80">Remember me</span>
            </label>
            <Link
              href="/forgot-password"
              className="rounded-sm text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
            >
              Forgot password?
            </Link>
          </div>

          {serverError && (
            <p role="alert" className="text-sm text-red-400">
              {serverError}
            </p>
          )}

          <Button
            type="submit"
            disabled={isSubmitting}
            className="mt-2 h-11 w-full rounded-lg bg-[#FF5C00] text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {isSubmitting ? "Signing in…" : "Sign In"}
          </Button>
        </form>

        <div className="mt-8 text-center text-sm">
          <span className="text-white/50">New to Bikry? </span>
          <Link
            href={`/signup${
              redirectTo !== "/onboarding"
                ? `?next=${encodeURIComponent(redirectTo)}`
                : ""
            }`}
            className="rounded-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
          >
            Create an account
          </Link>
        </div>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-white/55">
          <HugeiconsIcon icon={LockIcon} className="size-3.5" />
          <span>Secure sign in</span>
        </div>
      </div>
    </div>
  )
}

export default Login
