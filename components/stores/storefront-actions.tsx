"use client"

import { useEffect, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowUpRight01Icon,
  CheckmarkCircle01Icon,
  Copy01Icon,
} from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/**
 * The shopper-facing address of a store, with a way to get to it and copy it.
 *
 * The address is shown even when the store is not live: it is the store's
 * identity, and a merchant setting up a custom domain or a campaign link needs
 * it before the page is public. Only the visit action is withheld, because
 * following it would land on a 404 and read as a broken product.
 */
export function StorefrontActions({
  url,
  isLive,
  className,
  showUrl = true,
}: {
  url: string
  isLive: boolean
  className?: string
  showUrl?: boolean
}) {
  const [copied, setCopied] = useState(false)

  // Reset on a timer rather than leaving "Copied" on screen forever, which
  // would make the button useless the second time.
  useEffect(() => {
    if (!copied) {
      return
    }

    const timer = setTimeout(() => setCopied(false), 2000)

    return () => clearTimeout(timer)
  }, [copied])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      // Clipboard access can be refused, and this can run over plain HTTP where
      // the API is unavailable. The address is on screen and selectable, so
      // there is nothing worth interrupting the merchant with.
    }
  }

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {showUrl && (
        <span
          title={url}
          className="max-w-[16rem] truncate rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 font-mono text-xs text-white/50"
        >
          {url.replace(/^https?:\/\//, "")}
        </span>
      )}

      {isLive ? (
        <Button
          asChild
          size="sm"
          variant="outline"
          className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
        >
          <a href={url} target="_blank" rel="noreferrer">
            Visit store
            <HugeiconsIcon icon={ArrowUpRight01Icon} className="size-3.5" />
          </a>
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled
          title="Publish your page to make this address live"
          className="h-8 rounded-lg border-white/10 bg-transparent text-xs text-white/30"
        >
          Not live yet
        </Button>
      )}

      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={handleCopy}
        aria-label={copied ? "Address copied" : "Copy store address"}
        className="h-8 rounded-lg px-2 text-xs text-white/50 hover:bg-white/5 hover:text-white"
      >
        <HugeiconsIcon
          icon={copied ? CheckmarkCircle01Icon : Copy01Icon}
          className={cn("size-3.5", copied && "text-emerald-400")}
        />
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  )
}
