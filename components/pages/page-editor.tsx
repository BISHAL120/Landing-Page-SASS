"use client"

import { useCallback, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon, MagicWand01Icon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import type { SectionAccess } from "@/lib/marketplace/queries"
import {
  publishPage,
  rollbackPage,
  savePageDraft,
  unpublishPage,
  type UnownedSection,
} from "@/lib/pages/actions"
import { PAGE_PUBLISHED_FLAG, PAGE_PUBLISHED_VALUE } from "@/lib/pages/flash"
import type { PublicationSummary } from "@/lib/pages/schema"
import { createStarterDocument } from "@/lib/sections/starter"
import type { PageDocument, SectionInstance } from "@/lib/sections/types"
import { validateDocument } from "@/lib/sections/validate"
import type { StorefrontData } from "@/lib/sections/context"

import { PreviewPane } from "./preview-pane"
import { PublishBar } from "./publish-bar"
import { SectionList } from "./section-list"
import { SectionPicker } from "./section-picker"
import { useAutosave } from "./use-autosave"

/**
 * The page editor.
 *
 * Left: the page's sections and, for the selected one, its content. Right: a
 * live preview of the draft, rendered by the same components the storefront
 * uses. Autosave keeps the draft current without a Save button, and publishing
 * snapshots it into an immutable version.
 */
export function PageEditor({
  workspaceId,
  workspaceSlug,
  storeId,
  storefrontUrl,
  initialDocument,
  initialRevision,
  initialPublications,
  isPublished,
  sectionAccess,
  data,
}: {
  workspaceId: string
  workspaceSlug: string
  storeId: string
  storefrontUrl: string
  initialDocument: PageDocument
  initialRevision: number
  initialPublications: PublicationSummary[]
  isPublished: boolean
  /** Marketplace install state per registry key, resolved on the server. */
  sectionAccess: Record<string, SectionAccess>
  data: StorefrontData
}) {
  const router = useRouter()

  const [document, setDocument] = useState<PageDocument>(initialDocument)
  const [selectedId, setSelectedId] = useState<string | null>(
    initialDocument.sections[0]?.instanceId ?? null
  )
  const [busy, setBusy] = useState(false)

  /**
   * Takes back the sections a save refused.
   *
   * A refused section cannot be left in the local document: every later autosave
   * would fail the same way and the editor would look broken. Removing it is what
   * makes the next save succeed, so the toast explains why rather than only
   * complaining.
   */
  const removeUnowned = useCallback((sections: UnownedSection[]) => {
    const ids = new Set(sections.map((section) => section.instanceId))
    const first = sections[0]
    const name = first?.name ?? first?.registryKey ?? "A section"

    setDocument((current) => ({
      ...current,
      sections: current.sections.filter(
        (section) => !ids.has(section.instanceId)
      ),
    }))
    setSelectedId((current) =>
      current !== null && ids.has(current) ? null : current
    )

    const why =
      first?.reason === "PURCHASE_REQUIRED"
        ? "Paid sections are not available yet."
        : first?.reason === "NOT_PUBLISHED"
          ? "It is no longer available."
          : "It is not included in your plan."

    toast.error(
      sections.length === 1
        ? `${name} was removed`
        : `${sections.length} sections were removed`,
      { description: `${why} It has been taken off this page.` }
    )
  }, [])

  const autosave = useAutosave<PageDocument>({
    value: document,
    initialRevision,
    save: (value, revision) =>
      savePageDraft(workspaceId, storeId, value, revision),
    onMessage: (message) =>
      toast.error("Could not save", { description: message }),
    onUnowned: removeUnowned,
  })

  const validation = useMemo(() => validateDocument(document), [document])

  const imageChoices = data.images.map((image) => ({
    storagePath: image.storagePath,
    altText: image.altText,
  }))

  // Stable identities: SectionList attaches window listeners during a drag and
  // re-subscribes whenever these change. Redefining them every render tore the
  // listeners down and re-added them on each drag frame.
  const addSection = useCallback((instance: SectionInstance) => {
    setDocument((current) => ({
      ...current,
      sections: [...current.sections, instance],
    }))
    setSelectedId(instance.instanceId)
  }, [])

  const updateSection = useCallback(
    (instanceId: string, props: Record<string, unknown>) => {
      setDocument((current) => ({
        ...current,
        sections: current.sections.map((section) =>
          section.instanceId === instanceId ? { ...section, props } : section
        ),
      }))
    },
    []
  )

  /**
   * Moves a section to a new position.
   *
   * `to` is an insertion index — the gap the card was dropped into — so removing
   * the card first shifts every later gap down by one. Without that correction a
   * card dragged downwards lands one place short of where it was dropped.
   */
  const reorderSections = useCallback((from: number, to: number) => {
    setDocument((current) => {
      const sections = [...current.sections]
      const [moved] = sections.splice(from, 1)

      if (!moved) {
        return current
      }

      sections.splice(to > from ? to - 1 : to, 0, moved)

      return { ...current, sections }
    })
  }, [])

  /** Opening a card closes whichever was open, so only one set of fields shows. */
  const toggleSection = useCallback((instanceId: string) => {
    setSelectedId((current) => (current === instanceId ? null : instanceId))
  }, [])

  const removeSection = useCallback((instanceId: string) => {
    setDocument((current) => ({
      ...current,
      sections: current.sections.filter(
        (section) => section.instanceId !== instanceId
      ),
    }))
    setSelectedId((current) => (current === instanceId ? null : current))
  }, [])

  const applyStarterTemplate = useCallback(() => {
    const starter = createStarterDocument()

    setDocument(starter)
    setSelectedId(starter.sections[0]?.instanceId ?? null)
  }, [])

  async function handlePublish() {
    setBusy(true)

    try {
      // Save first so the published version is the one on screen, not whatever
      // the last autosave happened to capture.
      const saved = await autosave.saveNow()

      if (!saved) {
        toast.error("Could not save your changes", {
          description: "Publishing needs the latest version saved first.",
        })
        return
      }

      // No document argument: the action validates and publishes the stored
      // draft, so the checks and the published content cannot diverge.
      const result = await publishPage(workspaceId, storeId)

      if (!result.ok) {
        toast.error("Could not publish", {
          description: result.error,
        })
        return
      }

      toast.success("Your store is live", {
        description: `Published as version ${result.sequence}.`,
      })

      router.push(
        `/dashboard/${workspaceSlug}/stores/${storeId}?${PAGE_PUBLISHED_FLAG}=${PAGE_PUBLISHED_VALUE}`
      )
    } catch {
      // A Server Action that rejects must not leave the bar busy forever: every
      // button in it is disabled while `busy` is true.
      toast.error("Could not publish", {
        description: "The request did not complete. Please try again.",
      })
    } finally {
      setBusy(false)
    }
  }

  async function handleUnpublish() {
    setBusy(true)

    try {
      const result = await unpublishPage(workspaceId, storeId)

      if (!result.ok) {
        toast.error("Could not unpublish", { description: result.error })
        return
      }

      toast.success("Your store is no longer public")
      router.refresh()
    } catch {
      toast.error("Could not unpublish", {
        description: "The request did not complete. Please try again.",
      })
    } finally {
      setBusy(false)
    }
  }

  async function handleRollback(revisionId: string) {
    setBusy(true)

    try {
      const result = await rollbackPage(workspaceId, storeId, revisionId)

      if (!result.ok) {
        toast.error("Could not restore that version", {
          description: result.error,
        })
        return
      }

      toast.success("Version restored")
      router.refresh()
    } catch {
      toast.error("Could not restore that version", {
        description: "The request did not complete. Please try again.",
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Scrolls with the page rather than sticking. It reports state and holds
          the publish action; neither needs to follow you down a 150vh pane. */}
      <PublishBar
        state={autosave.state}
        issues={validation.issues}
        publications={initialPublications}
        isPublished={isPublished}
        busy={busy}
        onPublish={() => void handlePublish()}
        onUnpublish={() => void handleUnpublish()}
        onRollback={(revisionId) => void handleRollback(revisionId)}
      />

      {autosave.state === "conflict" && (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-4 py-3"
        >
          <div className="flex items-start gap-2">
            <HugeiconsIcon
              icon={Alert02Icon}
              className="mt-0.5 size-4 shrink-0 text-amber-400"
            />
            <p className="text-sm text-amber-100/90">
              This page was changed in another tab or by someone else. Your
              version has not been saved.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                autosave.acknowledgeConflict()
                toast.info("Keeping your version", {
                  description: "Saving it over the other change now.",
                })
              }}
              className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
            >
              Keep mine
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => {
                // The editor is keyed on the server's draft revision, so
                // refreshing remounts it with the stored document. Adopting the
                // prop here would read the value from before the refresh.
                router.refresh()
                toast.info("Reloading the latest version")
              }}
              className="h-8 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
            >
              Reload latest
            </Button>
          </div>
        </div>
      )}

      {validation.issues.length > 0 && autosave.state !== "conflict" && (
        <div className="shrink-0 rounded-xl border border-white/10 bg-[#121212] px-4 py-3">
          <h2 className="text-xs font-medium tracking-wide text-white/40 uppercase">
            Before publishing
          </h2>

          <ul className="mt-2 flex flex-col gap-1">
            {validation.issues.slice(0, 6).map((issue, index) => (
              <li
                key={`${issue.instanceId}-${issue.field ?? index}`}
                className="text-xs text-amber-300/80"
              >
                {issue.message}
              </li>
            ))}
          </ul>

          {validation.issues.length > 6 && (
            <p className="mt-1 text-xs text-white/40">
              and {validation.issues.length - 6} more
            </p>
          )}
        </div>
      )}

      {/* Two panes of matching height, each scrolling on its own.
          Both read --editor-pane-height, so they stay the same size and
          their scroll areas line up. Their headers sit outside the scrolling
          bodies, so "Add section" and the device switcher stay put while the
          content beside them moves. */}
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="flex flex-col gap-4 lg:h-[var(--editor-pane-height)] lg:w-[380px] lg:shrink-0">
          {/* Outside the scrolling body, so "Add section" stays reachable no
              matter how far down the fields you are. */}
          <div className="flex shrink-0 items-center justify-between gap-3">
            <h2 className="text-xs font-medium tracking-wide text-white/40 uppercase">
              Sections
            </h2>
            <SectionPicker
              catalog={sectionAccess}
              onAdd={addSection}
              disabled={autosave.state === "conflict"}
            />
          </div>

          {/* The scrolling body. `min-h-0` is what lets a flex child shrink
              below its content, which is what makes the overflow happen here
              rather than stretching the pane past its own height. */}
          <div className="scrollbar-none flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
            <SectionList
              sections={document.sections}
              expandedId={selectedId}
              issues={validation.issues}
              images={imageChoices}
              disabled={autosave.state === "conflict"}
              onToggle={toggleSection}
              onReorder={reorderSections}
              onRemove={removeSection}
              onUpdateProps={updateSection}
            />

            {document.sections.length === 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={applyStarterTemplate}
                className="h-10 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
              >
                <HugeiconsIcon icon={MagicWand01Icon} className="size-4" />
                Start with a template
              </Button>
            )}
          </div>
        </div>

        <PreviewPane sections={validation.renderable} data={data} />
      </div>

      <p className="shrink-0 text-xs text-white/35">
        Your page is served at{" "}
        <a
          href={storefrontUrl}
          className="text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          {storefrontUrl.replace(/^https?:\/\//, "")}
        </a>
        {isPublished ? "" : " once you publish it"}.
      </p>
    </div>
  )
}
