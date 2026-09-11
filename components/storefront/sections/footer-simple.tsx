"use client"

import { toSafeHref } from "@/lib/sections/urls"

import { SectionShell } from "../section-shell"
import { useStorefrontData, useStorefrontTheme } from "../context"
import type { FooterSimpleProps } from "@/lib/sections/definitions/footer-simple"

export function FooterSimpleSection({ props }: { props: FooterSimpleProps }) {
  const theme = useStorefrontTheme()
  const data = useStorefrontData()

  const contactEmail = props.showContactEmail ? data.settings.contactEmail : ""
  const supportUrl = props.showSupportLink ? data.settings.supportUrl : ""

  return (
    <SectionShell background={props.background} spacing={props.spacing}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <p
            className="font-heading text-base font-semibold"
            style={{ color: theme.textPrimary }}
          >
            {data.storeName}
          </p>

          {props.links.length > 0 && (
            <ul className="flex flex-wrap gap-x-5 gap-y-2">
              {props.links.map((link, index) => (
                <li key={`${link.label}-${index}`}>
                  <a
                    href={toSafeHref(link.href)}
                    className="text-sm transition-opacity hover:opacity-80"
                    style={{ color: theme.textMuted }}
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>

        {(contactEmail || supportUrl) && (
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {contactEmail && (
              <a
                href={`mailto:${contactEmail}`}
                className="text-sm transition-opacity hover:opacity-80"
                style={{ color: theme.textMuted }}
              >
                {contactEmail}
              </a>
            )}

            {supportUrl && (
              <a
                href={toSafeHref(supportUrl)}
                className="text-sm transition-opacity hover:opacity-80"
                style={{ color: theme.textMuted }}
              >
                Support
              </a>
            )}
          </div>
        )}

        <p
          className="border-t pt-6 text-xs"
          style={{ borderColor: theme.border, color: theme.textMuted }}
          // The default copyright line reads the current year, which is
          // evaluated once on the server and again in the browser. Suppressing
          // the warning is the honest fix: the two values only differ across a
          // year boundary, and the server's answer is correct at render time.
          suppressHydrationWarning
        >
          {props.copyright || `© ${new Date().getFullYear()} ${data.storeName}`}
        </p>
      </div>
    </SectionShell>
  )
}
