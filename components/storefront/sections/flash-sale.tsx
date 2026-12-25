"use client"

import { useEffect, useState } from "react"

import { formatDateTime } from "@/lib/format"
import {
  countdownRemaining,
  formatCountdownParts,
  parseDhakaLocal,
} from "@/lib/offers/time"
import type { FlashSaleProps } from "@/lib/sections/definitions/flash-sale"

import { useStorefrontTheme } from "../context"
import { SectionButton, SectionHeading, SectionShell } from "../section-shell"

/**
 * Countdown section. Time is only read after mount so the server HTML and the
 * first client render agree; expiry simply swaps the timer for a message.
 */
export function FlashSaleSection({ props }: { props: FlashSaleProps }) {
  const theme = useStorefrontTheme()
  const ends = parseDhakaLocal(props.endsAt)
  const endsMs = ends?.getTime() ?? null
  const [now, setNow] = useState<number | null>(null)

  useEffect(() => {
    if (endsMs === null) {
      return
    }

    // Kick the first reading asynchronously so mount does not set state
    // synchronously inside the effect, and so SSR and first client render agree.
    const kick = window.setTimeout(() => setNow(Date.now()), 0)
    const timer = window.setInterval(() => setNow(Date.now()), 1000)

    return () => {
      window.clearTimeout(kick)
      window.clearInterval(timer)
    }
  }, [endsMs])

  const remaining =
    endsMs !== null && now !== null ? countdownRemaining(endsMs, now) : null
  const expired = remaining?.expired === true
  const showTimer = remaining !== null && !remaining.expired

  const units = remaining
    ? [
        { label: "Days", value: remaining.days },
        { label: "Hours", value: remaining.hours },
        { label: "Minutes", value: remaining.minutes },
        { label: "Seconds", value: remaining.seconds },
      ]
    : []

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <div className="flex flex-col gap-5">
        <SectionHeading
          eyebrow="Limited time"
          heading={props.headline}
          subheading={props.subheading}
        />

        {expired ? (
          <p
            role="status"
            className="inline-flex w-fit items-center rounded-lg border px-4 py-2 text-sm font-medium"
            style={{ borderColor: theme.border, color: theme.textMuted }}
          >
            This offer has ended.
          </p>
        ) : showTimer ? (
          <div
            role="timer"
            aria-label={`Offer ends in ${formatCountdownParts(remaining)}`}
            className="flex flex-wrap gap-2"
          >
            {units.map((unit) => (
              <div
                key={unit.label}
                className="flex min-w-16 flex-col items-center rounded-lg border px-3 py-2"
                style={{
                  borderColor: theme.border,
                  backgroundColor: theme.surface,
                }}
              >
                <span
                  className="font-heading text-xl font-semibold tabular-nums"
                  style={{ color: theme.textPrimary }}
                >
                  {String(unit.value).padStart(2, "0")}
                </span>
                <span className="text-[10px] tracking-wide uppercase" style={{ color: theme.textMuted }}>
                  {unit.label}
                </span>
              </div>
            ))}
          </div>
        ) : endsMs !== null ? (
          <p className="text-sm" style={{ color: theme.textMuted }}>
            Ends {formatDateTime(ends?.toISOString() ?? null)}
          </p>
        ) : null}

        {!expired && (
          <SectionButton label={props.ctaLabel} href={props.ctaHref} />
        )}
      </div>
    </SectionShell>
  )
}
