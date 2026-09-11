"use client"

import * as React from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { CrossIcon, Menu01Icon } from "@hugeicons/core-free-icons"

import { cn } from "@/lib/utils"

// Rooted (`/#dashboard`) rather than bare (`#dashboard`) so these still resolve
// from the legal and support pages, which render the same header.
const NAV_LINKS = [
  { label: "Product", href: "/#dashboard" },
  { label: "Marketplace", href: "/#marketplace" },
  { label: "Pricing", href: "/#pricing" },
  { label: "Examples", href: "/#store-examples" },
]

function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2.5" aria-label="LaunchLayer home">
      <span className="size-8 rounded-lg bg-[#FF5C00] shadow-[0_0_20px_rgba(255,92,0,0.4)]" />
      <span className="text-lg font-semibold tracking-tight text-white">
        Launch<span className="text-[#FF5C00]">Layer</span>
      </span>
    </Link>
  )
}

export function SiteHeader() {
  const [menuOpen, setMenuOpen] = React.useState(false)

  return (
    <header className="sticky top-0 z-50 bg-black/10 pt-6 px-3">
      <div className="mx-auto flex h-16 w-full container items-center justify-between gap-4 px-4 sm:px-6 lg:px-4 border border-white/40 rounded-xl backdrop-blur-md ">
        <Logo />

        <nav className="hidden items-center gap-1 lg:flex" aria-label="Main">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="rounded-md px-3.5 py-2 text-sm font-medium text-white/70 transition-colors hover:text-white"
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <div className="hidden items-center gap-5 lg:flex">
          <Link
            href="/login"
            className="text-sm font-medium text-white/80 transition-colors hover:text-white"
          >
            Log in
          </Link>
          <Link
            href="/signup"
            className="rounded-lg bg-[#FF5C00] px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
          >
            Create Your Store
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setMenuOpen((prev) => !prev)}
          className="inline-flex size-10 items-center justify-center rounded-md text-white transition-colors hover:bg-white/10 lg:hidden"
          aria-expanded={menuOpen}
          aria-controls="mobile-menu"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
        >
          <HugeiconsIcon
            icon={menuOpen ? CrossIcon : Menu01Icon}
            className="size-5"
            strokeWidth={2}
          />
        </button>
      </div>

      {/* Mobile menu */}
      <div
        className={cn(
          "overflow-hidden transition-[max-height,opacity] duration-300 ease-out lg:hidden",
          menuOpen ? "max-h-96 opacity-100" : "max-h-0 opacity-0"
        )}
        aria-hidden={!menuOpen}
        // Removes the collapsed menu from the tab order and the accessibility
        // tree. `max-h-0 opacity-0` hides it visually, but its links stayed
        // focusable, so keyboard users tabbed through invisible items.
        inert={!menuOpen}
      >
        <nav className="flex flex-col gap-1 border-t border-white/5 px-4 py-4">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              onClick={() => setMenuOpen(false)}
              className="rounded-md px-3 py-2.5 text-sm font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white"
            >
              {link.label}
            </Link>
          ))}
          <div className="mt-2 flex flex-col gap-2 border-t border-white/5 pt-4">
            <Link
              href="/login"
              onClick={() => setMenuOpen(false)}
              className="px-3 py-2 text-center text-sm font-medium text-white/80 transition-colors hover:text-white"
            >
              Log in
            </Link>
            <Link
              href="/signup"
              onClick={() => setMenuOpen(false)}
              className="rounded-lg bg-[#FF5C00] px-5 py-2.5 text-center text-sm font-semibold text-white"
            >
              Create Your Store
            </Link>
          </div>
        </nav>
      </div>
    </header>
  )
}
