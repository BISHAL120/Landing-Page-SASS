"use client"

import * as React from "react"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  GithubIcon,
  Linkedin01Icon,
  TwitterIcon,
} from "@hugeicons/core-free-icons"

const FOOTER_COLUMNS = [
  {
    title: "Product",
    links: [
      { label: "Features", href: "#" },
      { label: "Dashboard", href: "#" },
      { label: "Integrations", href: "#" },
      { label: "Pricing", href: "#pricing" },
    ],
  },
  {
    title: "Marketplace",
    links: [
      { label: "All Sections", href: "#marketplace" },
      { label: "New Sections", href: "#" },
      { label: "Popular", href: "#" },
      { label: "Collections", href: "#" },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "About", href: "#" },
      { label: "Careers", href: "#" },
      { label: "Partners", href: "#" },
      { label: "Contact", href: "#" },
    ],
  },
  {
    title: "Resources",
    links: [
      { label: "Docs", href: "#" },
      { label: "Help Center", href: "#" },
      { label: "Blog", href: "#" },
      { label: "Changelog", href: "#" },
    ],
  },
]

const SOCIAL_LINKS = [
  { label: "Twitter", icon: TwitterIcon, href: "#" },
  { label: "LinkedIn", icon: Linkedin01Icon, href: "#" },
  { label: "GitHub", icon: GithubIcon, href: "#" },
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

function NewsletterForm() {
  const [email, setEmail] = React.useState("")
  const [subscribed, setSubscribed] = React.useState(false)

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!email.trim()) return
    setSubscribed(true)
  }

  return (
    <div>
      <h3 className="text-sm font-semibold text-white">Stay in the loop</h3>
      <p className="mt-1 text-sm text-white/50">Get tips and updates to grow your store.</p>
      {subscribed ? (
        <p className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-emerald-400">
          Thanks for subscribing!
        </p>
      ) : (
        <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-3 sm:flex-row">
          <label htmlFor="newsletter-email" className="sr-only">
            Email address
          </label>
          <input
            id="newsletter-email"
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Enter your email"
            className="w-full flex-1 rounded-lg border border-white/10 bg-[#1a1a1a] px-4 py-3 text-sm text-white placeholder:text-white/40 focus:border-[#FF5C00]/60 focus:outline-none sm:max-w-xs"
          />
          <button
            type="submit"
            className="rounded-lg bg-[#FF5C00] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A]"
          >
            Subscribe
          </button>
        </form>
      )}
    </div>
  )
}

export function FooterSection() {
  return (
    <footer className="relative isolate bg-black px-5 pb-8 pt-4 sm:px-8 lg:px-12">
      <div className="mx-auto max-w-[1440px]">
        {/* Main footer */}
        <div className="grid grid-cols-2 gap-10 sm:grid-cols-3 lg:grid-cols-[1.5fr_repeat(4,1fr)] lg:gap-8">
          {/* Logo + tagline */}
          <div className="col-span-2 sm:col-span-3 lg:col-span-1 lg:max-w-xs">
            <Logo />
            <p className="mt-4 text-sm leading-relaxed text-white/50">
              The fastest way to build, launch and grow high-converting online stores.
            </p>
          </div>

          {/* Link columns — 2x2 on mobile/tablet, 4 across on desktop */}
          {FOOTER_COLUMNS.map((column) => (
            <nav key={column.title} aria-label={column.title}>
              <h3 className="text-sm font-semibold text-white">{column.title}</h3>
              <ul className="mt-4 space-y-3">
                {column.links.map((link) => (
                  <li key={link.label}>
                    <Link
                      href={link.href}
                      className="text-sm text-white/50 transition-colors hover:text-white"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        {/* Newsletter */}
        <div className="mt-12 border-t border-white/10 pt-10">
          <NewsletterForm />
        </div>

        {/* Bottom bar */}
        <div className="mt-8 flex flex-col items-center justify-between gap-4 border-t border-white/10 pt-6 sm:flex-row">
          <p className="text-xs text-white/40">&copy; 2026 LaunchLayer</p>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-1 text-xs text-white/40">
              <Link href="#" className="transition-colors hover:text-white">
                Privacy
              </Link>
              <span aria-hidden="true">|</span>
              <Link href="#" className="transition-colors hover:text-white">
                Terms
              </Link>
            </div>

            <div className="flex items-center gap-2">
              {SOCIAL_LINKS.map((social) => (
                <a
                  key={social.label}
                  href={social.href}
                  aria-label={social.label}
                  className="flex size-8 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/60 transition-colors hover:border-[#FF5C00]/40 hover:text-[#FF5C00]"
                >
                  <HugeiconsIcon icon={social.icon} className="size-4" strokeWidth={2} />
                </a>
              ))}
            </div>
          </div>
        </div>
      </div>
    </footer>
  )
}
