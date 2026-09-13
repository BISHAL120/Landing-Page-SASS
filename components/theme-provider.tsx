"use client"

import * as React from "react"
import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes"

function ThemeProvider({
  children,
  ...props
}: React.ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      scriptProps={{
        // next-themes renders an inline <script> to set the theme before the
        // first paint. On the server that has to be a real script so the browser
        // runs it while parsing the HTML. On the client React 19 refuses to
        // execute a script it renders, and logs "Encountered a script tag while
        // rendering React component" — so there it is rendered as an inert data
        // block (`text/plain`) instead, which React accepts silently. next-themes
        // already marks the element `suppressHydrationWarning`, which covers the
        // server/client attribute difference. This is the remedy the Next.js
        // "preventing flash before hydration" guide documents for this warning.
        type:
          typeof window === "undefined" ? "text/javascript" : "text/plain",
      }}
      {...props}
    >
      <ThemeHotkey />
      {children}
    </NextThemesProvider>
  )
}

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) {
    return false
  }

  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  )
}

function ThemeHotkey() {
  const { setTheme } = useTheme()

  React.useEffect(() => {
    // Development only. In production this let any visitor flip the appearance
    // of a merchant's published page with a stray keypress, which is not a
    // behaviour a storefront should have.
    if (process.env.NODE_ENV === "production") {
      return
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat) {
        return
      }

      if (event.metaKey || event.ctrlKey || event.altKey) {
        return
      }

      // `event.key` is undefined for keydown events that did not originate from
      // a real key press - password managers and extensions dispatch those, and
      // a password field is exactly where they fire. Calling .toLowerCase() on
      // it throws and kills the consumer.
      if (typeof event.key !== "string" || event.key.toLowerCase() !== "d") {
        return
      }

      if (isTypingTarget(event.target)) {
        return
      }

      // Functional update, so the listener does not have to be torn down and
      // re-added every time the theme changes.
      setTheme((current) => (current === "dark" ? "light" : "dark"))
    }

    window.addEventListener("keydown", onKeyDown)

    return () => {
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [setTheme])

  return null
}

export { ThemeProvider }
