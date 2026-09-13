"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import type { DraftSaveResult, UnownedSection } from "@/lib/pages/actions"

/**
 * Debounced autosave with optimistic-concurrency handling.
 *
 * Worth its own hook rather than an effect in the editor for three reasons:
 *
 * - An edit that lands while a save is in flight must not be lost. By then the
 *   debounce timer has already fired, so nothing else would schedule another.
 * - A caller that needs the stored draft to be current — publishing — has to be
 *   able to wait for a save in progress rather than race it.
 * - A conflict must stay visible. Silently retrying would overwrite whatever the
 *   other session wrote, which is the exact situation the revision prevents.
 *
 * "Dirty" is derived from the value rather than stored: setting it would mean
 * calling setState synchronously inside the scheduling effect, which triggers a
 * cascading render on every keystroke.
 *
 * Failures are handled here rather than by the caller because a save can fail in
 * two different ways, and neither may leave the editor unable to save again:
 * the action can return `{ok: false}`, or it can reject outright (a dropped
 * connection, an expired session). A rejected promise used to skip the state
 * reset and hang the whole editor on "Saving…".
 */

export type SaveState = "saved" | "dirty" | "saving" | "conflict"

export type Autosave = {
  state: SaveState
  /**
   * Saves now, waiting for a save already in flight first.
   *
   * Resolves true only when the stored draft matches the current value, which is
   * what lets publishing depend on it. Saves nothing when they already match.
   */
  saveNow: () => Promise<boolean>
  /** Keeps the local version, discarding the stale revision. */
  acknowledgeConflict: () => void
}

/**
 * Automatic retries per edit.
 *
 * Bounded because a save that fails for a reason retrying cannot fix — a
 * permission error, a page that no longer exists — would otherwise be retried
 * forever. Any new edit resets the count, so a passing outage does not leave the
 * editor permanently out of retries.
 */
const MAX_SAVE_RETRIES = 3

export function useAutosave<T>(input: {
  value: T
  initialRevision: number
  delay?: number
  save: (value: T, revision: number) => Promise<DraftSaveResult>
  onMessage: (message: string) => void
  /**
   * Called when a save was refused because it added a marketplace section the
   * workspace does not own. The caller removes those instances; that edit is
   * what makes the next save succeed, so this path is not retried as-is.
   */
  onUnowned?: (sections: UnownedSection[]) => void
}): Autosave {
  const { value, delay = 1200, save, onMessage, onUnowned } = input

  // The value the server last accepted. Held in state so "dirty" can be computed
  // during render, and in a ref so async callbacks can read it without a stale
  // closure.
  const [savedValue, setSavedValue] = useState<T>(value)
  const [saving, setSaving] = useState(false)
  const [conflictRevision, setConflictRevision] = useState<number | null>(null)
  // Incremented after every completed save, so the scheduling effect re-runs for
  // an edit that arrived mid-save.
  const [savedTick, setSavedTick] = useState(0)
  // Incremented after a failed save, so the scheduling effect re-runs and tries
  // again instead of leaving the edit unsaved until the next keystroke.
  const [retryTick, setRetryTick] = useState(0)

  const latestValue = useRef(value)
  const savedValueRef = useRef(value)
  const latestRevision = useRef(input.initialRevision)
  const inFlight = useRef<Promise<boolean> | null>(null)
  const blocked = useRef(false)
  const retries = useRef(0)
  const previousValue = useRef(value)
  const saveRef = useRef(save)
  const onMessageRef = useRef(onMessage)
  const onUnownedRef = useRef(onUnowned)

  // Synced after render rather than during it: writing a ref while rendering is
  // not allowed, and these are only read from callbacks and timers, which run
  // after the effect has.
  useEffect(() => {
    // A new edit is a fresh attempt. The previous failures may have been
    // transient, and the merchant should not be left unable to save because an
    // outage used up the retries.
    if (previousValue.current !== value) {
      previousValue.current = value
      retries.current = 0
    }

    latestValue.current = value
    saveRef.current = save
    onMessageRef.current = onMessage
    onUnownedRef.current = onUnowned
  })

  /**
   * Reports a failure and schedules a retry.
   *
   * Returns false so callers can `return handleFailure(...)` and keep the
   * "did the save succeed" answer in one place.
   */
  const handleFailure = useCallback((message: string): boolean => {
    retries.current += 1

    // Only the first failure of a streak is worth a message: repeating it on
    // each automatic retry would stack identical toasts for one problem.
    if (retries.current === 1) {
      onMessageRef.current(message)
    }

    if (retries.current <= MAX_SAVE_RETRIES) {
      setRetryTick((tick) => tick + 1)
    }

    return false
  }, [])

  const runSave = useCallback(async (): Promise<boolean> => {
    if (blocked.current) {
      return false
    }

    const snapshot = latestValue.current

    setSaving(true)

    let result: DraftSaveResult

    try {
      result = await saveRef.current(snapshot, latestRevision.current)
    } catch {
      // A rejected Server Action is not a returned failure. Without this branch
      // the state stayed "saving" for good: the scheduling effect refuses to
      // start a save while one is "in flight", and a rejected promise was never
      // cleared, so every later edit was silently dropped.
      setSaving(false)
      return handleFailure("Could not save your changes. Retrying…")
    }

    setSaving(false)

    if (!result.ok) {
      if (result.currentRevision !== undefined) {
        blocked.current = true
        setConflictRevision(result.currentRevision)
        return false
      }

      // A section the workspace does not own. The caller removes it, and that
      // edit is the fix — retrying the same document would fail identically, so
      // this is handed over rather than retried.
      if (result.unowned && result.unowned.length > 0) {
        // The draft may already have been stored at a new revision before the
        // refusal surfaced. Adopting it keeps the next save (the one that drops
        // the section) from looking like a conflict.
        if (result.revision !== undefined) {
          latestRevision.current = result.revision
        }

        onUnownedRef.current?.(result.unowned)
        return false
      }

      return handleFailure(result.error)
    }

    savedValueRef.current = snapshot
    latestRevision.current = result.revision
    retries.current = 0

    setSavedValue(snapshot)
    setSavedTick((tick) => tick + 1)

    return true
  }, [handleFailure])

  /** Starts a save unless one is already running, in which case it joins it. */
  const startSave = useCallback((): Promise<boolean> => {
    if (inFlight.current) {
      return inFlight.current
    }

    const promise = runSave().finally(() => {
      inFlight.current = null
    })

    inFlight.current = promise

    return promise
  }, [runSave])

  // The only place a save is scheduled. Nothing is set here, so a keystroke
  // cannot cascade a render.
  useEffect(() => {
    if (blocked.current || inFlight.current) {
      return
    }

    if (value === savedValueRef.current) {
      return
    }

    const timer = setTimeout(() => {
      void startSave()
    }, delay)

    return () => clearTimeout(timer)
  }, [value, savedTick, retryTick, delay, startSave])

  // An edit still inside the debounce window when the editor goes away used to
  // be dropped: leaving the page cleared the timer and nothing else ever sent
  // the change. Sending it here is best effort — a full page unload is covered
  // by the beforeunload guard below.
  useEffect(() => {
    return () => {
      if (blocked.current || inFlight.current) {
        return
      }

      if (latestValue.current === savedValueRef.current) {
        return
      }

      void saveRef
        .current(latestValue.current, latestRevision.current)
        .catch(() => undefined)
    }
  }, [])

  const saveNow = useCallback(async (): Promise<boolean> => {
    if (blocked.current) {
      return false
    }

    // Waits rather than racing: a save already in flight is about to change the
    // revision this one would have been sent with.
    if (inFlight.current) {
      await inFlight.current
    }

    if (blocked.current) {
      return false
    }

    // Already current, so publishing can rely on the stored draft as it is.
    if (latestValue.current === savedValueRef.current) {
      return true
    }

    return await startSave()
  }, [startSave])

  const acknowledgeConflict = useCallback(() => {
    // Keeping the local version means saving over whatever the server holds, so
    // the stale revision is discarded and the next save is accepted.
    blocked.current = false
    retries.current = 0

    setConflictRevision((current) => {
      if (current !== null) {
        latestRevision.current = current
      }

      return null
    })

    setSavedTick((tick) => tick + 1)
  }, [])

  const state: SaveState =
    conflictRevision !== null
      ? "conflict"
      : saving
        ? "saving"
        : value !== savedValue
          ? "dirty"
          : "saved"

  const unsaved = state === "dirty" || state === "saving"

  // Closing the tab mid-edit is the one case a client-side flush cannot cover,
  // so the browser is asked to confirm instead of losing the work silently.
  useEffect(() => {
    if (!unsaved) {
      return
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      // Chrome requires returnValue to be set as well as preventDefault.
      event.returnValue = ""
    }

    window.addEventListener("beforeunload", handleBeforeUnload)

    return () => window.removeEventListener("beforeunload", handleBeforeUnload)
  }, [unsaved])

  return { state, saveNow, acknowledgeConflict }
}
