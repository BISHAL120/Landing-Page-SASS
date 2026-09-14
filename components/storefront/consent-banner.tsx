"use client"

import { useSyncExternalStore } from "react"

/**
 * The storefront's consent banner.
 *
 * Only shown when the store is set to `REQUIRED`. At `OPTIONAL` the events are
 * recorded with the visitor's consent state attached, so a banner would be
 * noise - and asking for something that is not required trains people to
 * dismiss the question.
 *
 * It writes the same `bikry_consent` cookie the analytics beacon and the Meta
 * Pixel read, then reloads: both decide whether to send at load time, so a
 * choice made after the fact has to be given a fresh page to take effect on.
 */
const CONSENT_COOKIE = "bikry_consent"
const CONSENT_MAX_AGE_SECONDS = 60 * 60 * 24 * 180

/** Nothing to subscribe to: the answer changes only on a reload. */
function subscribe(): () => void {
  return () => {}
}

function decisionRecorded(): boolean {
  try {
    return document.cookie
      .split(";")
      .some((entry) => entry.trim().startsWith(`${CONSENT_COOKIE}=`))
  } catch {
    // Cookies blocked outright: treat as decided, so the banner does not follow
    // a visitor who cannot answer it.
    return true
  }
}

export function StorefrontConsentBanner({ mode }: { mode: string }) {
  // Read through `useSyncExternalStore` rather than an effect. The server has no
  // `document`, so the server snapshot is "hidden" and the client snapshot
  // decides after hydration - which is what a `useState` in an effect would have
  // done, at the cost of a cascading render.
  const visible = useSyncExternalStore(
    subscribe,
    () => mode === "REQUIRED" && !decisionRecorded(),
    () => false
  )

  if (!visible) {
    return null
  }

  function decide(granted: boolean) {
    try {
      const value = encodeURIComponent(
        JSON.stringify({
          advertising: granted,
          marketing: granted,
          analytics: granted,
        })
      )

      document.cookie = `${CONSENT_COOKIE}=${value}; path=/; max-age=${CONSENT_MAX_AGE_SECONDS}; samesite=lax`
    } catch {
      // Nothing more to try; the choice simply is not recorded.
    }

    // A fresh page is what re-evaluates the beacon and the Pixel against the
    // choice just made.
    window.location.reload()
  }

  return (
    <div
      role="dialog"
      aria-label="Cookie choices"
      className="fixed inset-x-0 bottom-0 z-50 border-t border-white/10 bg-[#121212]/95 px-4 py-4 backdrop-blur"
    >
      <div className="mx-auto flex max-w-4xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm leading-relaxed text-white/70">
          This store would like to use cookies to measure visits and
          advertising. Nothing is recorded until you choose.
        </p>

        <div className="flex shrink-0 items-center gap-3">
          <button
            type="button"
            onClick={() => decide(false)}
            className="h-9 rounded-lg border border-white/15 bg-transparent px-4 text-sm text-white/70 transition-colors hover:bg-white/5 hover:text-white"
          >
            Decline
          </button>
          <button
            type="button"
            onClick={() => decide(true)}
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A]"
          >
            Accept
          </button>
        </div>
      </div>
    </div>
  )
}
