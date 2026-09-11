"use client"

import { useEffect, useRef } from "react"
import { usePathname, useRouter } from "next/navigation"
import { toast } from "sonner"

/**
 * Shows a toast after a redirect.
 *
 * A redirect unmounts the page that did the work, so it cannot toast for
 * itself. The destination reads a query flag instead — but a toast fired on
 * every render would repeat on refresh and on back-navigation, so the flag is
 * removed from the URL as soon as it has been used.
 */
/**
 * The caller decides whether to render this at all, by matching the query flag
 * against `searchParams` on the server — so the flag and its value are not
 * passed down. The flag itself is cleared below.
 */
export function FlashToast({
  title,
  description,
}: {
  title: string
  description?: string
}) {
  const pathname = usePathname()
  const router = useRouter()

  // Guards against React's development double-invoke, which would otherwise
  // show the same toast twice.
  const shown = useRef(false)

  useEffect(() => {
    if (shown.current) {
      return
    }

    shown.current = true

    toast.success(title, description ? { description } : undefined)

    // Drop the flag so a refresh or a Back into this page does not repeat it.
    router.replace(pathname, { scroll: false })
  }, [pathname, router, title, description])

  return null
}
