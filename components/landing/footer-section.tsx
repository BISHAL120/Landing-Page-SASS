import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  GithubIcon,
  Linkedin01Icon,
  TwitterIcon,
} from "@hugeicons/core-free-icons"

import { BrandLogo } from "@/components/brand"

/**
 * Footer navigation.
 *
 * Section links are rooted (`/#pricing`) so they resolve from any page that
 * renders this footer, not just the landing page.
 *
 * The Company and Resources entries other than Contact and Help Center have no
 * destination yet — there is no docs site, blog or changelog — so they render
 * as plain text rather than as a link to nowhere. A `#` href jumps the visitor
 * back to the top of the page and a crawler treats it as a real destination,
 * so it is worse than not being a link at all. Give these a destination when
 * those surfaces exist.
 */
const FOOTER_COLUMNS = [
  {
    title: "Product",
    links: [
      { label: "Features", href: "/#dashboard" },
      { label: "Dashboard", href: "/#dashboard" },
      { label: "Analytics", href: "/#analytics" },
      { label: "Pricing", href: "/#pricing" },
    ],
  },
  {
    title: "Marketplace",
    links: [
      { label: "Design Marketplace", href: "/#marketplace" },
      { label: "Example Stores", href: "/#store-examples" },
      { label: "Use Cases", href: "/#use-cases" },
      { label: "FAQ", href: "/#faq" },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "About", href: null },
      { label: "Careers", href: null },
      { label: "Partners", href: null },
      { label: "Contact", href: "/support" },
    ],
  },
  {
    title: "Resources",
    links: [
      { label: "Docs", href: null },
      { label: "Help Center", href: "/support" },
      { label: "Blog", href: null },
      { label: "Changelog", href: null },
    ],
  },
]

/**
 * Social profiles.
 *
 * No accounts exist yet, and guessing a handle would send visitors to somebody
 * else's profile, so these are shown but marked as unavailable rather than
 * linking somewhere arbitrary.
 */
const SOCIAL_LINKS = [
  { label: "Twitter", icon: TwitterIcon, href: null },
  { label: "LinkedIn", icon: Linkedin01Icon, href: null },
  { label: "GitHub", icon: GithubIcon, href: null },
]

function Logo() {
  return (
    <Link href="/" className="flex items-center">
      <BrandLogo height={40} />
    </Link>
  )
}

export function FooterSection() {
  return (
    <footer className="relative isolate bg-black px-5 pb-8 pt-4 sm:px-8 lg:px-12">
      {/* Divider at the top of the footer */}
      <div className="absolute inset-x-0 top-0 h-px bg-white/10" />
      <div className="mx-auto max-w-[1440px]">
        {/* Main footer */}
        <div className="grid grid-cols-2 gap-10 sm:grid-cols-3 lg:grid-cols-[1.5fr_repeat(4,1fr)] lg:gap-8">
          {/* Logo + tagline */}
          <div className="col-span-2 sm:col-span-3 lg:col-span-1 lg:max-w-xs">
            <Logo />
            <p className="mt-4 text-sm leading-relaxed text-white/50">
              The fastest way for Bangladeshi sellers to build, launch and grow
              high-converting online stores.
            </p>
          </div>

          {/* Link columns — 2x2 on mobile/tablet, 4 across on desktop */}
          {FOOTER_COLUMNS.map((column) => (
            <nav key={column.title} aria-label={column.title}>
              <h3 className="text-sm font-semibold text-white">{column.title}</h3>
              <ul className="mt-4 space-y-3">
                {column.links.map((link) => (
                  <li key={link.label}>
                    {link.href ? (
                      <Link
                        href={link.href}
                        className="rounded-sm text-sm text-white/55 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
                      >
                        {link.label}
                      </Link>
                    ) : (
                      <span
                        className="text-sm text-white/50"
                        title="Coming soon"
                      >
                        {link.label}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        {/* Bottom bar */}
        <div className="mt-8 flex flex-col items-center justify-between gap-4 border-t border-white/10 pt-6 sm:flex-row">
          <p className="text-xs text-white/55">&copy; 2026 Bikry</p>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-1 text-xs text-white/55">
              <Link
                href="/privacy"
                className="rounded-sm transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
              >
                Privacy
              </Link>
              <span aria-hidden="true">|</span>
              <Link
                href="/terms"
                className="rounded-sm transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
              >
                Terms
              </Link>
            </div>

            <div className="flex items-center gap-2">
              {SOCIAL_LINKS.map((social) =>
                social.href ? (
                  <a
                    key={social.label}
                    href={social.href}
                    aria-label={social.label}
                    className="flex size-8 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/60 transition-colors hover:border-[#FF5C00]/40 hover:text-[#FF5C00] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
                  >
                    <HugeiconsIcon
                      icon={social.icon}
                      className="size-4"
                      strokeWidth={2}
                    />
                  </a>
                ) : (
                  <span
                    key={social.label}
                    aria-label={`${social.label} (coming soon)`}
                    title="Coming soon"
                    className="flex size-8 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/45"
                  >
                    <HugeiconsIcon
                      icon={social.icon}
                      className="size-4"
                      strokeWidth={2}
                    />
                  </span>
                )
              )}
            </div>
          </div>
        </div>
      </div>
    </footer>
  )
}
