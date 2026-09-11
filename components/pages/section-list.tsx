"use client"

import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { createPortal } from "react-dom"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  Cancel01Icon,
  DragDropVerticalIcon,
} from "@hugeicons/core-free-icons"

import { cn } from "@/lib/utils"
import { getSectionDefinition } from "@/lib/sections/registry"
import type { ValidationIssue } from "@/lib/sections/validate"
import type { SectionInstance } from "@/lib/sections/types"

import { SectionFields } from "./section-fields"

/**
 * The page's sections: an accordion you reorder by dragging.
 *
 * Each card expands in place to show its own settings, so the section being
 * edited and the fields that edit it are the same object on screen rather than
 * two panels the reader has to connect.
 *
 * Reordering uses pointer events rather than the HTML5 drag-and-drop API. The
 * browser's own drag cannot be styled, does not fire on touch, and could not be
 * driven by automated input at all — which meant the reordering could be assumed
 * but never checked. Pointer events give the same behaviour with full control
 * over what the drag looks like, and they are what kanban boards use for exactly
 * this reason.
 *
 * Because a drag needs a pointer, the grip is also a button: focus it and press
 * the arrow keys to move the card.
 */

type IssueMaps = Map<string, Map<string, string>>

/** Movement before a press becomes a drag, so a plain click still works. */
const DRAG_THRESHOLD_PX = 4

export function SectionList({
  sections,
  expandedId,
  issues,
  images,
  disabled,
  onToggle,
  onReorder,
  onRemove,
  onUpdateProps,
}: {
  sections: SectionInstance[]
  expandedId: string | null
  issues: ValidationIssue[]
  images: { storagePath: string; altText: string }[]
  disabled?: boolean
  onToggle: (instanceId: string) => void
  /** `to` is an insertion index: the gap the card is dropped into. */
  onReorder: (from: number, to: number) => void
  onRemove: (instanceId: string) => void
  onUpdateProps: (instanceId: string, props: Record<string, unknown>) => void
}) {
  const listRef = useRef<HTMLUListElement>(null)

  // A press that may become a drag. Held in state, not only in a ref, because
  // the effect below attaches its listeners when the press begins — whether it
  // becomes a drag is decided later, by movement.
  const [pressedIndex, setPressedIndex] = useState<number | null>(null)
  // Set once the pointer has moved far enough to count as a drag.
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  // The gap the card would land in.
  const [dropIndex, setDropIndex] = useState<number | null>(null)

  // Where the pointer is, for the card that follows it. `pointermove` fires far
  // more often than the screen refreshes, so the value is coalesced to one
  // update per frame rather than one per event.
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const pointerRef = useRef({ x: 0, y: 0 })
  const frame = useRef(0)

  // The width the floating card should be, read from the list so it matches the
  // cards it came from rather than a hardcoded guess.
  const [dragWidth, setDragWidth] = useState(0)

  // Mirrors for the window listeners, which are attached once per drag and would
  // otherwise read the values from the render that started it.
  const dragIndexRef = useRef<number | null>(null)
  const dropIndexRef = useRef<number | null>(null)
  const pressed = useRef<{ index: number; y: number } | null>(null)

  const issueCount = new Map<string, number>()
  const issuesBySection: IssueMaps = new Map()

  for (const issue of issues) {
    issueCount.set(
      issue.instanceId,
      (issueCount.get(issue.instanceId) ?? 0) + 1
    )

    if (issue.field) {
      const forSection =
        issuesBySection.get(issue.instanceId) ?? new Map<string, string>()
      forSection.set(issue.field, issue.message)
      issuesBySection.set(issue.instanceId, forSection)
    }
  }

  const endDrag = useCallback(
    (commit: boolean) => {
      const from = dragIndexRef.current
      const to = dropIndexRef.current

      if (commit && from !== null && to !== null) {
        onReorder(from, to)
      }

      dragIndexRef.current = null
      dropIndexRef.current = null
      pressed.current = null

      if (frame.current) {
        cancelAnimationFrame(frame.current)
        frame.current = 0
      }

      setPressedIndex(null)
      setDragIndex(null)
      setDropIndex(null)
      setPointer(null)
      document.body.style.removeProperty("user-select")
    },
    [onReorder]
  )

  /**
   * Which gap the pointer is over.
   *
   * Measured against the real cards only, ignoring the placeholder. The
   * placeholder moves as the pointer moves, so measuring it would make each
   * answer depend on the previous one and the gap could oscillate.
   */
  const gapUnderPointer = useCallback((clientY: number): number => {
    const cards = listRef.current?.querySelectorAll<HTMLElement>("[data-card]")

    if (!cards || cards.length === 0) {
      return 0
    }

    for (let index = 0; index < cards.length; index += 1) {
      const bounds = cards[index]!.getBoundingClientRect()

      if (clientY < bounds.top + bounds.height / 2) {
        return index
      }
    }

    return cards.length
  }, [])

  useEffect(() => {
    if (pressedIndex === null) {
      return
    }

    function handleMove(event: PointerEvent) {
      // The threshold: a press that has not moved is a click on the grip, not a
      // reorder. Starting on every press would make a card jump whenever someone
      // only meant to focus the handle.
      if (dragIndexRef.current === null) {
        const started = pressed.current

        if (
          !started ||
          Math.abs(event.clientY - started.y) < DRAG_THRESHOLD_PX
        ) {
          return
        }

        dragIndexRef.current = pressedIndex
        setDragIndex(pressedIndex)
        // Width taken now, while the card is still in the list and measurable.
        setDragWidth(listRef.current?.getBoundingClientRect().width ?? 0)
        // Placed at once rather than on the next frame, so the card appears
        // under the pointer instead of jumping to it.
        setPointer({ x: event.clientX, y: event.clientY })
        // Keeps the drag from selecting text as the pointer crosses the pane.
        document.body.style.userSelect = "none"
      }

      const gap = gapUnderPointer(event.clientY)
      dropIndexRef.current = gap
      setDropIndex(gap)

      pointerRef.current = { x: event.clientX, y: event.clientY }

      if (!frame.current) {
        frame.current = requestAnimationFrame(() => {
          frame.current = 0
          setPointer({ ...pointerRef.current })
        })
      }
    }

    function handleUp() {
      endDrag(true)
    }

    function handleCancel() {
      endDrag(false)
    }

    function handleKey(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        handleCancel()
      }
    }

    window.addEventListener("pointermove", handleMove)
    window.addEventListener("pointerup", handleUp)
    window.addEventListener("pointercancel", handleCancel)
    window.addEventListener("keydown", handleKey)

    return () => {
      window.removeEventListener("pointermove", handleMove)
      window.removeEventListener("pointerup", handleUp)
      window.removeEventListener("pointercancel", handleCancel)
      window.removeEventListener("keydown", handleKey)
    }
  }, [pressedIndex, endDrag, gapUnderPointer])

  function startPress(
    event: ReactPointerEvent<HTMLButtonElement>,
    index: number
  ) {
    if (disabled || event.button !== 0) {
      return
    }

    pressed.current = { index, y: event.clientY }
    setPressedIndex(index)
  }

  /** Keyboard equivalent of a drag, on the grip. */
  function nudge(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const forward = event.key === "ArrowDown"
    const backward = event.key === "ArrowUp"

    if (!forward && !backward) {
      return
    }

    const target = forward ? index + 2 : index - 1

    if (target < 0 || target > sections.length) {
      return
    }

    event.preventDefault()
    onReorder(index, target)
  }

  if (sections.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-white/15 px-6 py-10 text-center">
        <p className="text-sm text-white/60">Your page is empty</p>
        <p className="text-xs text-white/40">
          Start with a template, or add sections one at a time.
        </p>
      </div>
    )
  }

  const dragging = dragIndex !== null

  // The gaps immediately before and after the dragged card are where it already
  // sits, so offering to drop it there would promise a move that changes
  // nothing. This is a property of the dragged card, not of the card being
  // rendered: checking it per card made it true at the gap's own index, every
  // time, and the placeholder never appeared.
  const isNoopGap =
    dragging && (dropIndex === dragIndex || dropIndex === dragIndex + 1)

  // The card in flight, described for the preview. Read here rather than at each
  // call site so the two placements cannot end up showing different things.
  const draggedSection = dragIndex === null ? null : sections[dragIndex]
  const draggedDefinition = draggedSection
    ? getSectionDefinition(
        draggedSection.component,
        draggedSection.variant,
        draggedSection.version
      )
    : null

  const dropPreview =
    dragging && draggedSection ? (
      <DropPlaceholder
        label={draggedDefinition?.name ?? draggedSection.component}
        category={draggedDefinition?.category ?? "Unknown"}
        isExpanded={draggedSection.instanceId === expandedId}
      />
    ) : null

  /**
   * The card being carried.
   *
   * Rendered through a portal onto `document.body` rather than inside the list.
   * The pane it came from is a scroll container, so anything left in place there
   * would be clipped at the pane's edge and would scroll with the list instead of
   * following the pointer.
   *
   * `pointer-events-none` is what makes the drag work at all: without it this
   * element would sit under the cursor and swallow the moves that position it.
   *
   * The offset puts the pointer roughly where the grip was, so the card hangs
   * from the cursor rather than jumping its top-left corner onto it.
   */
  const carried =
    dragging && draggedSection && pointer
      ? createPortal(
          <div
            aria-hidden="true"
            style={{
              width: dragWidth || undefined,
              transform: `translate3d(${pointer.x - 30}px, ${pointer.y - 18}px, 0)`,
            }}
            className="pointer-events-none fixed top-0 left-0 z-50 rounded-xl border border-[#FF5C00]/60 bg-[#141414] shadow-[0_16px_40px_rgba(0,0,0,0.55)]"
          >
            <div className="flex items-center gap-1.5 pl-1.5">
              <span className="flex size-5 shrink-0 items-center justify-center text-[#FF5C00]/70">
                <HugeiconsIcon icon={DragDropVerticalIcon} className="size-4" />
              </span>

              <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5 py-2.5">
                <CardTitle
                  label={draggedDefinition?.name ?? draggedSection.component}
                  category={draggedDefinition?.category ?? "Unknown"}
                  problems={issueCount.get(draggedSection.instanceId) ?? 0}
                />
              </div>

              <span className="flex size-7 shrink-0 items-center justify-center text-white/30">
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  className={cn(
                    "size-4 transition-transform duration-300",
                    draggedSection.instanceId === expandedId && "rotate-180"
                  )}
                />
              </span>

              {/* Holds the space the remove button occupies, so this lines up with
                the cards in the list. */}
              <span className="size-7 shrink-0" />
            </div>
          </div>,
          document.body
        )
      : null

  return (
    <>
      {carried}

      <ul ref={listRef} className="flex flex-col gap-2">
        {sections.map((section, index) => {
          const definition = getSectionDefinition(
            section.component,
            section.variant,
            section.version
          )

          const label = definition?.name ?? section.component
          const problems = issueCount.get(section.instanceId) ?? 0
          const isExpanded = section.instanceId === expandedId
          const isDragged = dragIndex === index

          return (
            <Fragment key={section.instanceId}>
              {dropIndex === index && !isNoopGap && dropPreview}

              <li
                data-card
                className={cn(
                  "rounded-xl border transition-colors",
                  isExpanded
                    ? "border-[#FF5C00]/50 bg-[#FF5C00]/[0.07]"
                    : "border-white/10 bg-white/[0.02]",
                  // Left exactly where it was and dimmed, so its original position
                  // stays visible for the whole drag.
                  isDragged && "border-dashed opacity-40",
                  dragging && !isDragged && "border-white/20"
                )}
              >
                <div className="flex items-center gap-1.5 pl-1.5">
                  {/* The grip, not the whole card: a draggable header would fight
                    with selecting its own title, and a draggable card would
                    break typing in the fields below. */}
                  <button
                    type="button"
                    disabled={disabled}
                    onPointerDown={(event) => startPress(event, index)}
                    onKeyDown={(event) => nudge(event, index)}
                    aria-label={`Reorder ${label}. Drag, or press the arrow keys.`}
                    // Without this a touch drag scrolls the pane instead of moving
                    // the card.
                    style={{ touchAction: "none" }}
                    className={cn(
                      "flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-white/25 transition-colors hover:text-white/70 focus-visible:ring-2 focus-visible:ring-[#FF5C00]/40 focus-visible:outline-none active:cursor-grabbing",
                      disabled && "cursor-not-allowed opacity-40"
                    )}
                  >
                    <HugeiconsIcon
                      icon={DragDropVerticalIcon}
                      className="size-4"
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggle(section.instanceId)}
                    aria-expanded={isExpanded}
                    className="flex min-w-0 flex-1 flex-col items-start gap-0.5 py-2.5 text-left"
                  >
                    <CardTitle
                      label={label}
                      category={definition?.category ?? "Unknown"}
                      problems={problems}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggle(section.instanceId)}
                    aria-label={
                      isExpanded ? `Collapse ${label}` : `Edit ${label}`
                    }
                    aria-expanded={isExpanded}
                    className="flex size-7 shrink-0 items-center justify-center rounded-lg text-white/45 transition-colors hover:bg-white/5 hover:text-white"
                  >
                    <HugeiconsIcon
                      icon={ArrowDown01Icon}
                      // Rotating rather than swapping icons, so it reads as one
                      // control opening instead of two replacing each other.
                      className={cn(
                        "size-4 transition-transform duration-300",
                        isExpanded && "rotate-180"
                      )}
                    />
                  </button>

                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onRemove(section.instanceId)}
                    aria-label={`Remove ${label}`}
                    className="flex size-7 shrink-0 items-center justify-center rounded-lg text-white/45 transition-colors hover:bg-red-500/10 hover:text-red-400 disabled:opacity-25"
                  >
                    <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
                  </button>
                </div>

                {/* Animating grid-template-rows from 0fr to 1fr gives content of
                  unknown height a real transition. `overflow-hidden` on the
                  middle element is what clips the collapse. */}
                <div
                  className={cn(
                    "grid transition-[grid-template-rows] duration-300 ease-out",
                    isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
                  )}
                >
                  <div className="overflow-hidden">
                    <div
                      className={cn(
                        "px-4 pt-3 pb-4 transition-opacity duration-300",
                        isExpanded ? "opacity-100" : "opacity-0"
                      )}
                    >
                      {isExpanded && definition ? (
                        <SectionFields
                          fields={definition.fields}
                          values={section.props}
                          issues={
                            issuesBySection.get(section.instanceId) ?? new Map()
                          }
                          images={images}
                          onChange={(props) =>
                            onUpdateProps(section.instanceId, props)
                          }
                        />
                      ) : null}
                    </div>
                  </div>
                </div>
              </li>
            </Fragment>
          )
        })}

        {dropIndex === sections.length && !isNoopGap && dropPreview}
      </ul>
    </>
  )
}

/**
 * The card's title and its status line.
 *
 * Shared by the card and the drop preview. The preview's whole job is to show
 * what will land where the pointer is, so the two are deliberately the same
 * markup — a separate simplified version would drift the moment either changed.
 */
function CardTitle({
  label,
  category,
  problems,
}: {
  label: string
  category: string
  problems: number
}) {
  return (
    <>
      <span className="truncate text-sm font-medium text-white">{label}</span>

      {problems > 0 ? (
        <span className="text-xs text-amber-400">
          {problems === 1 ? "1 thing to fix" : `${problems} things to fix`}
        </span>
      ) : (
        <span className="text-xs text-white/35">{category}</span>
      )}
    </>
  )
}

/**
 * Where the dragged card would land.
 *
 * Shows the card itself rather than the words "drop here": a preview of the
 * thing being moved is unambiguous, where a generic marker leaves the reader to
 * work out which card is in flight and what it looks like sitting there.
 *
 * The grip and chevron are rendered as plain elements, not buttons. This is a
 * preview — nothing here is interactive, and a focusable control inside a
 * placeholder would be a trap for anyone tabbing through the list.
 *
 * Deliberately header-height only. A card expanded to show its fields can be
 * very tall, and duplicating all of that as a ghost while the original sits
 * dimmed above would double the list for no extra information.
 */
function DropPlaceholder({
  label,
  category,
  isExpanded,
}: {
  label: string
  category: string
  isExpanded: boolean
}) {
  return (
    <li
      aria-hidden="true"
      data-placeholder
      // Faded deliberately. The card under the pointer is the vivid one; this
      // marks the slot it will occupy, so it states the position without
      // competing for attention with the thing being dragged.
      className="rounded-xl border border-dashed border-[#FF5C00]/30 opacity-40"
    >
      <div className="flex items-center gap-1.5 pl-1.5">
        <span className="flex size-5 shrink-0 items-center justify-center text-white/30">
          <HugeiconsIcon icon={DragDropVerticalIcon} className="size-4" />
        </span>

        <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5 py-2.5">
          <span className="truncate text-sm font-medium text-white/70">
            {label}
          </span>
          <span className="text-xs text-white/30">{category}</span>
        </div>

        <span className="flex size-7 shrink-0 items-center justify-center text-white/30">
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className={cn(
              "size-4 transition-transform duration-300",
              isExpanded && "rotate-180"
            )}
          />
        </span>

        {/* Holds the space the remove button occupies, so the preview's title
            lines up with the cards above and below it. */}
        <span className="size-7 shrink-0" />
      </div>
    </li>
  )
}
