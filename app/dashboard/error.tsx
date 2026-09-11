"use client"

import Link from "next/link"

import { Button } from "@/components/ui/button"

/**
 * Route-level error boundary for the dashboard.
 *
 * Without one, a thrown query error (the reads surface failures rather than
 * pretending the data is empty) fell through to the framework's default screen,
 * which carries none of the dashboard's chrome and offers no way back.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-[#0a0a0a] px-5 text-white">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#121212] p-6">
        <h1 className="font-heading text-lg font-semibold">
          Something went wrong
        </h1>

        <p className="mt-2 text-sm text-white/60">
          {error.message ||
            "The dashboard could not load. This is usually temporary."}
        </p>

        {/* The digest is what ties this screen to the server log line. */}
        {error.digest && (
          <p className="mt-2 text-xs text-white/30">Reference: {error.digest}</p>
        )}

        <div className="mt-5 flex flex-wrap gap-2">
          <Button
            type="button"
            onClick={reset}
            className="h-10 rounded-lg bg-[#FF5C00] px-5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A]"
          >
            Try again
          </Button>
          <Button
            asChild
            variant="outline"
            className="h-10 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
          >
            <Link href="/dashboard">Back to dashboard</Link>
          </Button>
        </div>
      </div>
    </div>
  )
}
