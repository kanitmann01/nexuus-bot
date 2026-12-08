// The face's activity store (spec 030): a module-level singleton, one per
// page/document, that every React root and every island shares. It replaces
// the FaceProvider that used to sit at the app root: the framework-free
// registry lives here in the shared chunk, and the hooks in FaceProvider.tsx
// read it with useSyncExternalStore.
import { ACTIVE_FACE_CONFIG, type FaceConfig } from './config'
import {
  comparePriority,
  type FaceActivitySource,
  type FaceMood,
  resolveActivityPriority,
} from './moods'

/** Scope of an activity: global desk/rail vs active modal takeover. */
export type FaceScope = 'global' | 'modal'

/** Viewport coordinate pair. */
export interface FacePoint {
  x: number
  y: number
}

/** One reported activity entry held in the store. */
export interface FaceActivityEntry {
  id: string
  mood: FaceMood
  label?: string | undefined
  source?: FaceActivitySource | undefined
  scope: FaceScope
  stepIndex?: number | undefined
  updatedAt: number
}

/** Resolved face state consumed by FaceSlot. */
export interface ResolvedFaceState {
  mood: FaceMood
  label?: string | undefined
  stepIndex?: number | undefined
  hasModalSlot: boolean
  lookTarget: FacePoint | null
  config: FaceConfig
}

/** Identity-stable action callbacks exposed by useFaceActions. */
export interface FaceActionsValue {
  setActivity: (entry: Omit<FaceActivityEntry, 'updatedAt'>) => void
  removeActivity: (id: string) => void
  notifyDone: (label?: string, scope?: FaceScope) => void
  registerModalSlot: (id: string) => void
  unregisterModalSlot: (id: string) => void
  setLookTarget: (point: FacePoint | null) => void
  subscribePointer: (listener: (point: FacePoint | null) => void) => () => void
}

/** Combined context shape returned by useFaceContext for convenience. */
export interface FaceContextValue extends FaceActionsValue {
  state: ResolvedFaceState
}

/** The three moods a busy primitive may name for its wait. */
export type FaceWaitMood = 'working' | 'thinking' | 'reading'

/** Options the busy primitives take for the face: mood, failed, quiet. */
export interface FaceWaitOptions {
  /** `working` (the default), `thinking` for a model call, `reading` for a read. */
  mood?: FaceWaitMood
  /** The component's failure state; while true the face holds blocked with the text. */
  failed?: string | boolean
  /** True for a wait whose end is not news (a first load, a poll, a refresh). */
  quiet?: boolean
}

/** One wait entry: the claims of every primitive carrying the same wait. */
interface WaitEntry {
  key: string
  scope: FaceScope
  mood: FaceMood
  label?: string | undefined
  /** The row the working eyes step down (the plugin description fill). */
  stepIndex?: number | undefined
  /** 'request' for a user wait, 'pass' for a quiet wait of its own. */
  source: FaceActivitySource
  /** Every claim stays quiet (the wait's end is not news) only if all are. */
  quiet: boolean
  /** At least one claim ended its wait while still mounted (not a sheet closing). */
  ended: boolean
  /** At least one claim released while its component named a failure. */
  failedSeen: boolean
  claims: Set<string>
  updatedAt: number
}

/** A done pulse waiting out the same commit's releases. */
interface PendingDone {
  label?: string | undefined
  scope: FaceScope
  timer: number
}

const activities = new Map<string, FaceActivityEntry>()
const waits = new Map<string, WaitEntry>()
const claimKeys = new Map<string, string>()
const donePulses = new Map<string, PendingDone>()
const modalSlots = new Set<string>()
let seq = 0
let hasModalSlot = false
let lookTarget: FacePoint | null = null
let snapshot: ResolvedFaceState = buildSnapshot()

const listeners = new Set<() => void>()
const pointerListeners = new Set<(point: FacePoint | null) => void>()
let pointerRef: FacePoint | null = null
let pointerWired = false

/** Tell every subscriber the resolved state changed. */
function bump(): void {
  snapshot = buildSnapshot()
  for (const listener of listeners) listener()
}

/** React's subscription for useSyncExternalStore. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The resolved state, stable between changes for useSyncExternalStore. */
function getSnapshot(): ResolvedFaceState {
  return snapshot
}

/** Pick the highest-priority entry for the given scope. */
function resolveForScope(
  entries: FaceActivityEntry[],
  scope: FaceScope,
): { mood: FaceMood; label?: string | undefined; stepIndex?: number | undefined } {
  let winner: FaceActivityEntry | null = null
  let winnerPriority = resolveActivityPriority('idle')

  for (const entry of entries) {
    if (entry.scope !== scope) continue
    const priority = resolveActivityPriority(entry.mood, entry.source)
    if (!winner) {
      winner = entry
      winnerPriority = priority
      continue
    }
    const cmp = comparePriority(priority, winnerPriority)
    if (cmp < 0 || (cmp === 0 && entry.updatedAt >= winner.updatedAt)) {
      winner = entry
      winnerPriority = priority
    }
  }

  if (!winner) return { mood: 'idle' }
  return { mood: winner.mood, label: winner.label, stepIndex: winner.stepIndex }
}

/** Resolve activities and wait claims into the one state the face shows. */
function buildSnapshot(): ResolvedFaceState {
  const all: FaceActivityEntry[] = [...activities.values()]
  for (const wait of waits.values()) {
    all.push({
      id: wait.key,
      mood: wait.mood,
      label: wait.label,
      source: wait.source,
      scope: wait.scope,
      stepIndex: wait.stepIndex,
      updatedAt: wait.updatedAt,
    })
  }
  const scope: FaceScope = hasModalSlot ? 'modal' : 'global'
  const active = resolveForScope(all, scope)
  return {
    mood: active.mood,
    label: active.label,
    stepIndex: active.stepIndex,
    hasModalSlot,
    lookTarget,
    config: ACTIVE_FACE_CONFIG,
  }
}

/** Add or replace one id-keyed activity. */
const setActivity = (entry: Omit<FaceActivityEntry, 'updatedAt'>): void => {
  activities.set(entry.id, { ...entry, updatedAt: ++seq })
  bump()
}

/** Withdraw one id-keyed activity. */
const removeActivity = (id: string): void => {
  if (activities.delete(id)) bump()
}

/** Hold done on the face for the config's 1.6 s, then fall back. */
const notifyDone = (label?: string, scope: FaceScope = 'global'): void => {
  const existing = donePulses.get(`pulse:${scope}`)
  if (existing) window.clearTimeout(existing.timer)
  const pulseId = `__face_done_pulse_${scope}__`
  activities.set(pulseId, {
    id: pulseId,
    mood: 'done',
    label,
    scope,
    updatedAt: ++seq,
  })
  const timer = window.setTimeout(() => {
    donePulses.delete(`pulse:${scope}`)
    if (activities.delete(pulseId)) bump()
  }, ACTIVE_FACE_CONFIG.motion.doneDurationMs)
  donePulses.set(`pulse:${scope}`, { label, scope, timer })
  bump()
}

/** A modal slot opened: the rail face hides while any is mounted. */
const registerModalSlot = (id: string): void => {
  modalSlots.add(id)
  if (!hasModalSlot) {
    hasModalSlot = true
    bump()
  }
}

/** The last modal slot closed: the rail face returns. */
const unregisterModalSlot = (id: string): void => {
  modalSlots.delete(id)
  if (hasModalSlot && modalSlots.size === 0) {
    hasModalSlot = false
    bump()
  }
}

/** Aim the face's gaze; identical targets change nothing. */
const setLookTarget = (next: FacePoint | null): void => {
  if (next === lookTarget) return
  if (next && lookTarget && next.x === lookTarget.x && next.y === lookTarget.y) return
  lookTarget = next
  bump()
}

/** Track the pointer for gaze; window listeners wire for the first subscriber. */
const subscribePointer = (listener: (point: FacePoint | null) => void): (() => void) => {
  pointerListeners.add(listener)
  listener(pointerRef)
  if (!pointerWired && typeof window !== 'undefined') {
    pointerWired = true
    /** Forward pointer coordinates to the faces. */
    const onPointerMove = (event: PointerEvent) => {
      pointerRef = { x: event.clientX, y: event.clientY }
      for (const l of pointerListeners) l(pointerRef)
    }
    /** Clear the gaze when the pointer leaves the document. */
    const onMouseLeave = () => {
      pointerRef = null
      for (const l of pointerListeners) l(null)
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    document.addEventListener('mouseleave', onMouseLeave)
    window.__faceStoreUnwirePointer = () => {
      window.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('mouseleave', onMouseLeave)
    }
  }
  return () => {
    pointerListeners.delete(listener)
    if (pointerListeners.size === 0 && pointerWired) {
      window.__faceStoreUnwirePointer?.()
      pointerWired = false
    }
  }
}

/** The identity-stable actions object; the hooks hand it out unchanged. */
const actions: FaceActionsValue = {
  setActivity,
  removeActivity,
  notifyDone,
  registerModalSlot,
  unregisterModalSlot,
  setLookTarget,
  subscribePointer,
}

/** The label identity of a wait: the sentence, without the pending verb's dots. */
function waitKeyLabel(label?: string): string {
  return (label ?? '').replace(/(?:\.\.\.|…)+$/, '')
}

/**
 * Register one primitive's claim on a wait. Claims that carry the same label
 * (a phase line and the pending button of one control, say) hold one entry,
 * so one wait puts one activity on the face however many primitives show it.
 */
export function claimWait(
  claimId: string,
  opts: {
    mood: FaceWaitMood
    label?: string | undefined
    quiet?: boolean | undefined
    scope?: FaceScope | undefined
    stepIndex?: number | undefined
  },
): void {
  const keyLabel = waitKeyLabel(opts.label)
  const key = keyLabel ? `${opts.scope ?? 'global'}|${keyLabel}` : `solo:${claimId}`
  const existing = waits.get(key)
  if (existing) {
    const pending = donePulses.get(key)
    if (pending) {
      window.clearTimeout(pending.timer)
      donePulses.delete(key)
    }
    existing.claims.add(claimId)
    // The wait's end is news unless every claim is quiet; a speaking claim
    // owns the mood and the label it came with, and ranks as the reader's
    // own work.
    if (!opts.quiet) {
      existing.quiet = false
      existing.source = 'request'
      existing.mood = opts.mood
      existing.label = opts.label
      existing.stepIndex = opts.stepIndex
      existing.updatedAt = ++seq
    }
  } else {
    // A quiet entry (a refresh line, a duplicate gate whose words differ
    // from its wait's phase) sits at the pass rank, so it never competes
    // with the reader's own work or a done (spec 029/030 rank rules).
    waits.set(key, {
      key,
      scope: opts.scope ?? 'global',
      mood: opts.mood,
      label: opts.label,
      stepIndex: opts.stepIndex,
      source: opts.quiet ? 'pass' : 'request',
      quiet: Boolean(opts.quiet),
      ended: false,
      failedSeen: false,
      claims: new Set([claimId]),
      updatedAt: ++seq,
    })
  }
  claimKeys.set(claimId, key)
  bump()
}

export interface ReleaseWaitInfo {
  /** The wait ended while its component stayed mounted (a real end, not a sheet closing). */
  done: boolean
  /** The component's failure state held the wait's outcome, so no done may fire. */
  failed: boolean
  quiet: boolean
}

/**
 * Withdraw one primitive's claim. The last claim to go removes the activity;
 * a real, unhushed, unfailed end gives the face done for the 1.6 s hold.
 */
export function releaseWait(claimId: string, info: ReleaseWaitInfo): void {
  const key = claimKeys.get(claimId)
  if (!key) return
  claimKeys.delete(claimId)
  const entry = waits.get(key)
  if (!entry) return
  entry.claims.delete(claimId)
  // The wait's outcome is the entry's decision, not the last claim's: any
  // claim that ended while mounted marks a real end, any claim released
  // under a failure holds the done back.
  if (info.done) entry.ended = true
  if (info.failed) entry.failedSeen = true
  if (info.quiet) entry.quiet = true
  if (entry.claims.size > 0) {
    bump()
    return
  }
  waits.delete(key)
  if (entry.ended && !entry.failedSeen && !entry.quiet) {
    const timer = window.setTimeout(() => {
      const pending = donePulses.get(key)
      if (!pending) return
      donePulses.delete(key)
      // A remounted or restarted wait keeps the face; no done for it.
      if (![...claimKeys.values()].includes(key)) {
        notifyDone(entry.label, entry.scope)
      }
    }, 0)
    donePulses.set(key, { label: entry.label, scope: entry.scope, timer })
  }
  bump()
}

/** For tests and the pending walk: every activity the store holds right now. */
export function listFaceActivities(): FaceActivityEntry[] {
  const all: FaceActivityEntry[] = [...activities.values()]
  for (const wait of waits.values()) {
    all.push({
      id: wait.key,
      mood: wait.mood,
      label: wait.label,
      source: wait.source,
      scope: wait.scope,
      stepIndex: wait.stepIndex,
      updatedAt: wait.updatedAt,
    })
  }
  return all
}

/** For tests: empty the store between cases. */
export function resetFaceStore(): void {
  for (const pulse of donePulses.values()) window.clearTimeout(pulse.timer)
  donePulses.clear()
  activities.clear()
  waits.clear()
  claimKeys.clear()
  modalSlots.clear()
  hasModalSlot = false
  lookTarget = null
  seq = 0
  bump()
}

declare global {
  interface Window {
    __faceStoreUnwirePointer?: () => void
  }
}

export { actions, getSnapshot, removeActivity, setActivity, subscribe }
