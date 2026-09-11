"use client"

import { useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Loading03Icon,
  RefreshIcon,
} from "@hugeicons/core-free-icons"
import { formatDistanceToNow } from "date-fns"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import type { PublicationSummary } from "@/lib/pages/schema"
import type { ValidationIssue } from "@/lib/sections/validate"

import type { SaveState } from "./use-autosave"

/**
 * Save state, publishing, and the version history.
 *
 * The save indicator is deliberately prominent: with autosave there is no Save
 * button to press, so "has my work been kept" has to be answerable at a glance.
 */
export function PublishBar({
  state,
  issues,
  publications,
  isPublished,
  busy,
  onPublish,
  onUnpublish,
  onRollback,
}: {
  state: SaveState
  issues: ValidationIssue[]
  publications: PublicationSummary[]
  isPublished: boolean
  busy: boolean
  onPublish: () => void
  onUnpublish: () => void
  onRollback: (revisionId: string) => void
}) {
  const [historyOpen, setHistoryOpen] = useState(false)

  // Every issue blocks, structural ones included: the server refuses to publish
  // while any exist, so a button that stayed enabled would only produce a
  // rejection the merchant could not act on from here.
  const canPublish = issues.length === 0 && state !== "conflict"

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#121212] px-4 py-3">
      <SaveIndicator state={state} />

      <div className="flex flex-wrap items-center gap-2">
        {publications.length > 0 && (
          <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="outline"
                className="h-9 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
              >
                Version history
              </Button>
            </DialogTrigger>

            <DialogContent className="max-h-[80vh] overflow-y-auto border-white/10 bg-[#121212] text-white sm:max-w-lg">
              <DialogHeader>
                <DialogTitle className="font-heading text-lg font-semibold text-white">
                  Version history
                </DialogTitle>
                <DialogDescription className="text-sm text-white/50">
                  Restoring an earlier version publishes a new version that
                  points at it. Nothing is overwritten.
                </DialogDescription>
              </DialogHeader>

              <ul className="flex flex-col gap-2">
                {publications.map((publication) => (
                  <li
                    key={publication.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2.5"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-sm text-white">
                        Version {publication.sequence}
                        {publication.kind === "ROLLBACK" && (
                          <span className="ml-2 text-xs text-amber-400">
                            Restored
                          </span>
                        )}
                      </span>
                      <span className="truncate text-xs text-white/40">
                        {formatDistanceToNow(
                          new Date(publication.publishedAt),
                          {
                            addSuffix: true,
                          }
                        )}
                        {publication.publishedBy
                          ? ` · ${publication.publishedBy}`
                          : ""}
                      </span>
                    </div>

                    {publication.isLive ? (
                      <span className="shrink-0 text-xs font-medium text-emerald-400">
                        Live
                      </span>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          onRollback(publication.revisionId)
                          setHistoryOpen(false)
                        }}
                        className="h-8 shrink-0 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
                      >
                        <HugeiconsIcon
                          icon={RefreshIcon}
                          className="size-3.5"
                        />
                        Restore
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </DialogContent>
          </Dialog>
        )}

        {isPublished && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onUnpublish}
            className="h-9 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
          >
            Unpublish
          </Button>
        )}

        <Button
          type="button"
          disabled={busy || !canPublish}
          onClick={onPublish}
          title={
            canPublish
              ? undefined
              : "Fix the outstanding issues before publishing"
          }
          className="h-9 rounded-lg bg-[#FF5C00] px-5 text-xs font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-50"
        >
          {isPublished ? "Publish changes" : "Publish"}
        </Button>
      </div>
    </div>
  )
}

function SaveIndicator({ state }: { state: SaveState }) {
  const config = {
    saved: {
      icon: CheckmarkCircle02Icon,
      label: "All changes saved",
      className: "text-emerald-400",
      spin: false,
    },
    dirty: {
      icon: Clock01Icon,
      label: "Unsaved changes",
      className: "text-white/45",
      spin: false,
    },
    saving: {
      icon: Loading03Icon,
      label: "Saving…",
      className: "text-white/60",
      spin: true,
    },
    conflict: {
      icon: Alert02Icon,
      label: "Changed in another tab",
      className: "text-amber-400",
      spin: false,
    },
  }[state]

  return (
    <p
      role="status"
      className={cn("flex items-center gap-2 text-xs", config.className)}
    >
      <HugeiconsIcon
        icon={config.icon}
        className={cn("size-4", config.spin && "animate-spin")}
      />
      {config.label}
    </p>
  )
}
