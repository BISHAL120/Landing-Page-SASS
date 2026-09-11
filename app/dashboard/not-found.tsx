import Link from "next/link"

import { Button } from "@/components/ui/button"

/**
 * Not-found screen for the dashboard.
 *
 * `notFound()` is thrown for an unknown store, a store the caller cannot see,
 * and an unknown workspace slug. Without this file those all rendered the
 * framework's default page, which has no way back into the product.
 */
export default function DashboardNotFound() {
  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-5 text-white">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#121212] p-6">
        <h1 className="font-heading text-lg font-semibold">
          We could not find that
        </h1>

        <p className="mt-2 text-sm text-white/60">
          It may have been deleted, or it may belong to a workspace you are not a
          member of.
        </p>

        <Button
          asChild
          className="mt-5 h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A]"
        >
          <Link href="/dashboard">Back to dashboard</Link>
        </Button>
      </div>
    </div>
  )
}
