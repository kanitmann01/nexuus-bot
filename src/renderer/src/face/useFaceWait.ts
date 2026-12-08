// The wait registration the busy primitives share (spec 030): once a wait
// has lasted the tenth of a second, its claim lands on the face store with
// the phase label; a failure named with `failed` holds blocked until the
// component clears it; a `quiet` wait ends without news. Unmounting
// withdraws the claim without a done.
import { useEffect, useRef, useState } from 'react'
import {
  claimWait,
  type FaceScope,
  type FaceWaitMood,
  type FaceWaitOptions,
  releaseWait,
  removeActivity,
  setActivity,
} from './store'

/** What a caller tells the face about one wait: mood, failed, quiet. */
export type { FaceWaitMood, FaceWaitOptions }

export interface UseFaceWaitArgs extends FaceWaitOptions {
  /** Whether the wait is running; the claim lands once it outlasts `delayMs`. */
  active: boolean
  /** The phase line's label, shown in the face tooltip. */
  label?: string | undefined
  /** The row the working eyes step down (the plugin description fill). */
  stepIndex?: number | undefined
  /** The no-flicker gate; 0 registers on the next render, 100 is the default. */
  delayMs?: number
  scope?: FaceScope
}

/**
 * Hold one claim on the face store for the duration of one wait.
 *
 * `claimId` is the primitive instance's stable id, so several primitives
 * carrying the same wait (a gate hook, a phase line, a pending button) each
 * hold their own claim and the store merges them into one activity.
 */
export function useFaceWait(
  claimId: string,
  {
    active,
    label,
    mood = 'working',
    failed = false,
    quiet = false,
    delayMs = 100,
    scope = 'global',
    stepIndex,
  }: UseFaceWaitArgs,
): void {
  // Past the gate: the claim lives from here until the wait ends or the
  // component unmounts.
  const [shown, setShown] = useState(false)

  // Read at release time through refs: a release's closure holds the render
  // that armed the effect, one render behind the flip.
  const failedRef = useRef(failed)
  failedRef.current = failed
  const quietRef = useRef(quiet)
  quietRef.current = quiet
  // True when active was seen true and then false while still mounted, so an
  // unmount (a sheet closing mid-request) never fires a done.
  const endedRef = useRef(false)
  const wasActiveRef = useRef(active)
  if (active) {
    endedRef.current = false
  } else if (wasActiveRef.current) {
    endedRef.current = true
  }
  wasActiveRef.current = active

  useEffect(() => {
    if (!active) {
      setShown(false)
      return undefined
    }
    if (delayMs <= 0) {
      setShown(true)
      return undefined
    }
    const timer = window.setTimeout(() => setShown(true), delayMs)
    return () => window.clearTimeout(timer)
  }, [active, delayMs])

  useEffect(() => {
    if (!shown) return undefined
    claimWait(claimId, { mood, label, quiet, scope, stepIndex })
    return () => {
      releaseWait(claimId, {
        done: endedRef.current,
        failed: Boolean(failedRef.current),
        quiet: quietRef.current,
      })
    }
  }, [shown, claimId, mood, label, quiet, scope, stepIndex])

  // The failure the component keeps: blocked with its text until it clears,
  // independent of the wait's own claim.
  useEffect(() => {
    if (!failed) return undefined
    const id = `${claimId}:failed`
    setActivity({
      id,
      mood: 'blocked',
      label: typeof failed === 'string' && failed ? failed : label,
      scope,
    })
    return () => removeActivity(id)
  }, [claimId, failed, label, scope])
}
