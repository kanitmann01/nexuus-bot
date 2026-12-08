import { useEffect, useId } from 'react'
import { type FaceScope, useFaceActions } from './FaceProvider'
import type { FaceActivitySource, FaceMood } from './moods'

/** Options accepted by useFaceActivity. */
export interface UseFaceActivityOptions {
  /** Mood to report while active. */
  mood: FaceMood
  /** Optional status label shown in the face tooltip. */
  label?: string | undefined
  /** 'request' for user-initiated foreground work, 'pass' for background work. */
  source?: FaceActivitySource | undefined
  /** 'global' (default) or 'modal' (drives the face during modal takeover). */
  scope?: FaceScope
  /** Optional row index for stepping focus (e.g. DescribePlugin). */
  stepIndex?: number | undefined
  /** Set false to pause/withdraw this activity without unmounting. Default true. */
  active?: boolean
}

/**
 * Report an activity to the face store with automatic cleanup on unmount.
 *
 * The store is module-level (spec 030), so an activity lands even without a
 * provider: it is visible to every root and island in the document.
 */
export function useFaceActivity({
  mood,
  label,
  source,
  scope = 'global',
  stepIndex,
  active = true,
}: UseFaceActivityOptions): void {
  const id = useId()
  const { setActivity, removeActivity } = useFaceActions()

  useEffect(() => {
    if (!active) {
      removeActivity(id)
      return undefined
    }
    setActivity({ id, mood, label, source, scope, stepIndex })
    return () => {
      removeActivity(id)
    }
  }, [id, setActivity, removeActivity, active, mood, label, source, scope, stepIndex])
}
