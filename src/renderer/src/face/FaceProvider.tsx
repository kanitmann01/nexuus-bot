// The face hooks (spec 030): the registry lives in the module store
// (face/store.ts) in the shared chunk, not in a provider. The hooks keep
// their names and shapes; there is no FaceProvider to mount any more, and
// every React root on the page reads the same store.
import { useMemo, useSyncExternalStore } from 'react'
import type {
  FaceActionsValue,
  FaceActivityEntry,
  FaceContextValue,
  FacePoint,
  FaceScope,
  FaceWaitMood,
  FaceWaitOptions,
  ResolvedFaceState,
} from './store'
import { actions, getSnapshot, subscribe } from './store'

export type {
  FaceActionsValue,
  FaceActivityEntry,
  FaceContextValue,
  FacePoint,
  FaceScope,
  FaceWaitMood,
  FaceWaitOptions,
  ResolvedFaceState,
}

/**
 * Read the identity-stable action callbacks. The store exists on every page,
 * so this never returns null; isolated component tests register like the app
 * does.
 */
export function useFaceActions(): FaceActionsValue {
  return actions
}

/**
 * Read the resolved face state, the same shape FaceProvider used to hand
 * down: mood, label, stepIndex, hasModalSlot, lookTarget, config.
 */
export function useFaceState(): ResolvedFaceState {
  return useSyncExternalStore(subscribe, getSnapshot)
}

/**
 * Read the combined face context: the resolved state plus the actions.
 */
export function useFaceContext(): FaceContextValue {
  const state = useFaceState()
  return useMemo(() => ({ state, ...actions }), [state])
}
