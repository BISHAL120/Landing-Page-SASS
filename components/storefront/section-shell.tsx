"use client"

import type { ReactNode } from "react"

import { toSafeHref } from "@/lib/sections/urls"
import { cn } from "@/lib/utils"

import { useStorefrontTheme } from "./context"

/**
 * The frame every section renders inside.
 *
 * Background and vertical rhythm come from here rather than from each section,
 * so the safe-style choices behave identically everywhere and a section author
 * cannot accidentally introduce a layout the design system does not have.
 */

const SPACING: Record<string, string> = {
  compact: "py-8 sm:py-10",
  normal: "py-14 sm:py-20",
  roomy: "py-20 sm:py-28",
}

export function SectionShell({
  background = "default",
  spacing = "normal",
  className,
  children,
}: {
  background?: string
  spacing?: string
  className?: string
  children: ReactNode
}) {
  const theme = useStorefrontTheme()

  return (
    <section
      className={cn(SPACING[spacing] ?? SPACING.normal, className)}
      style={backgroundStyle(background, theme)}
    >
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">{children}</div>
    </section>
  )
}

function backgroundStyle(
  background: string,
  theme: { surfaceMuted: string; accent: string }
): React.CSSProperties {
  if (background === "muted") {
    return { backgroundColor: theme.surfaceMuted }
  }

  if (background === "accent") {
    // A tint rather than a solid fill: the accent is a strong orange and a full
    // bleed of it fights with every button on the page.
    return {
      backgroundColor: theme.surfaceMuted,
      boxShadow: `inset 0 0 0 1px ${theme.accent}33`,
    }
  }

  return {}
}

/** Shared heading treatment, so every section titles itself the same way. */
export function SectionHeading({
  eyebrow,
  heading,
  subheading,
  align = "left",
  level = 2,
}: {
  eyebrow?: string
  heading?: string
  subheading?: string
  align?: string
  /**
   * Heading level. Heroes pass 1: a published page otherwise had no `<h1>` at
   * all, which costs both the document outline and the page's main title in
   * search results. Everything else stays an `<h2>`.
   */
  level?: 1 | 2
}) {
  const theme = useStorefrontTheme()

  if (!eyebrow && !heading && !subheading) {
    return null
  }

  const Heading = level === 1 ? "h1" : "h2"

  return (
    <header
      className={cn(
        "flex flex-col gap-3",
        align === "center" && "items-center text-center"
      )}
    >
      {eyebrow && (
        <p
          className="text-xs font-semibold tracking-[0.18em] uppercase"
          style={{ color: theme.accent }}
        >
          {eyebrow}
        </p>
      )}

      {heading && (
        <Heading
          className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl"
          style={{ color: theme.textPrimary }}
        >
          {heading}
        </Heading>
      )}

      {subheading && (
        <p
          className="max-w-2xl text-base leading-relaxed"
          style={{ color: theme.textMuted }}
        >
          {subheading}
        </p>
      )}
    </header>
  )
}

/**
 * The storefront's button.
 *
 * An anchor, not a form button. The only section that submits anything is the
 * checkout form, which is a client component with its own button; everything
 * else here is a link, and keeping it an anchor preserves middle-click, "open in
 * new tab" and the browser's own focus behaviour.
 */
export function SectionButton({
  label,
  href,
  align = "left",
}: {
  label: string
  href: string
  align?: string
}) {
  const theme = useStorefrontTheme()

  if (!label) {
    return null
  }

  return (
    <div className={cn(align === "center" && "flex justify-center")}>
      <a
        href={toSafeHref(href)}
        className="inline-flex h-12 items-center justify-center rounded-lg px-7 text-sm font-semibold transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
        style={{ backgroundColor: theme.accent, color: theme.accentText }}
      >
        {label}
      </a>
    </div>
  )
}
