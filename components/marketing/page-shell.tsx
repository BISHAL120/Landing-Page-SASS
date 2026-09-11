import Link from "next/link"

import { FooterSection } from "@/components/landing/footer-section"
import { SiteHeader } from "@/components/site-header"

/**
 * Shell for the public content pages (terms, privacy, support).
 *
 * These are the destinations behind the footer and the sign-up consent links,
 * so they carry the same header and footer as the landing page: navigation
 * should not dead-end just because the visitor left the marketing page.
 */
export function PageShell({
  title,
  intro,
  updated,
  children,
}: {
  title: string
  intro: string
  updated?: string
  children: React.ReactNode
}) {
  return (
    <div className="min-h-svh bg-black">
      <SiteHeader />

      <main className="px-5 py-16 sm:px-8 lg:px-12 lg:py-20">
        <div className="mx-auto max-w-3xl">
          <Link
            href="/"
            className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            &larr; Back to home
          </Link>

          <h1 className="mt-6 text-3xl font-semibold tracking-tight text-balance text-white sm:text-4xl lg:text-5xl">
            {title}
          </h1>
          <p className="mt-4 text-base text-pretty text-white/60 sm:text-lg">
            {intro}
          </p>

          {updated && (
            <p className="mt-3 text-xs text-white/40">Last updated {updated}</p>
          )}

          <div className="mt-12 flex flex-col gap-8">{children}</div>
        </div>
      </main>

      <FooterSection />
    </div>
  )
}

/**
 * A titled block of prose.
 *
 * Legal documents are read by scanning headings, so each section is a landmark
 * rather than a paragraph with a bold lead-in.
 */
export function ProseSection({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold tracking-tight text-white">
        {title}
      </h2>
      <div className="flex flex-col gap-3 text-sm leading-relaxed text-white/60 sm:text-base">
        {children}
      </div>
    </section>
  )
}

/**
 * Flags content that is drafted but not yet reviewed by counsel.
 *
 * Shipping placeholder legal text as though it were final is worse than
 * admitting the gap, so the notice stays visible until it is replaced.
 */
export function DraftNotice() {
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-4">
      <p className="text-sm text-amber-200/90">
        This document is a working draft covering how the product actually
        operates. It has not been reviewed by a lawyer and must be before public
        launch, together with any jurisdiction-specific requirements.
      </p>
    </div>
  )
}
