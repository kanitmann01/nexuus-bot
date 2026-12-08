import type { FaceBrainOptions, FaceClock } from './brain-types'

/** Default browser clock backed by performance.now and requestAnimationFrame. */
export function defaultClock(): Required<FaceClock> {
  return {
    now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    requestFrame: (cb) => window.requestAnimationFrame(cb),
    cancelFrame: (id) => window.cancelAnimationFrame(id),
    setTimer: (cb, ms) => window.setTimeout(cb, ms),
    clearTimer: (id) => window.clearTimeout(id),
    random: () => Math.random(),
  }
}

/** Fill any missing injected clock primitives from the browser clock. */
export function resolveFaceClock(options: FaceBrainOptions): Required<FaceClock> {
  const baseClock = defaultClock()
  return {
    now: options.clock?.now ?? baseClock.now,
    requestFrame: options.clock?.requestFrame ?? baseClock.requestFrame,
    cancelFrame: options.clock?.cancelFrame ?? baseClock.cancelFrame,
    setTimer: options.clock?.setTimer ?? baseClock.setTimer,
    clearTimer: options.clock?.clearTimer ?? baseClock.clearTimer,
    random: options.clock?.random ?? baseClock.random,
  }
}

/** Safe check for prefers-reduced-motion when jsdom omits matchMedia. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** True when the document is hidden in the current browser tab. */
export function isHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

interface SchedulerHooks {
  canSchedule: () => boolean
  syncNow: () => void
  nextWakeAt: () => number[]
  now: () => number
  onWake: () => void
  tick: (nowMs: number) => void
}

/** Own the one pending frame and one pending autonomous wake timer. */
export function createFaceScheduler(clock: Required<FaceClock>, hooks: SchedulerHooks) {
  let rafId: number | null = null
  let wakeTimerId: number | null = null

  function cancelPendingFrame(): void {
    if (rafId !== null) {
      clock.cancelFrame(rafId)
      rafId = null
    }
  }

  function cancelWakeTimer(): void {
    if (wakeTimerId !== null) {
      clock.clearTimer(wakeTimerId)
      wakeTimerId = null
    }
  }

  /** Request one animation frame when motion is needed. */
  function scheduleNextFrame(): void {
    if (!hooks.canSchedule()) {
      cancelPendingFrame()
      return
    }
    if (rafId !== null) return
    rafId = clock.requestFrame((frameNow) => {
      rafId = null
      if (!hooks.canSchedule()) return
      hooks.tick(frameNow)
    })
  }

  /** Schedule a single timer wake-up for the next autonomous blink or drift. */
  function scheduleSleepWake(): void {
    cancelWakeTimer()
    if (!hooks.canSchedule()) return
    hooks.syncNow()
    const candidates = hooks.nextWakeAt()
    if (candidates.length === 0) return
    const nextAt = Math.min(...candidates)
    const delay = Math.max(16, nextAt - hooks.now())
    wakeTimerId = clock.setTimer(() => {
      wakeTimerId = null
      if (!hooks.canSchedule()) return
      hooks.onWake()
      scheduleNextFrame()
    }, delay)
  }

  return {
    cancelPendingFrame,
    cancelWakeTimer,
    scheduleNextFrame,
    scheduleSleepWake,
    hasPendingFrame: () => rafId !== null,
  }
}
