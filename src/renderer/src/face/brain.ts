import { createFaceControls } from './brain-controls'
import { applyFaceDom } from './brain-dom'
import {
  type AutonomousState,
  advanceFaceEvents,
  allowsBlink,
  isContinuousMood,
  sampleInterval,
} from './brain-events'
import { clonePose, computeFaceTarget, integrateFacePose, posesNear } from './brain-pose'
import {
  createFaceScheduler,
  isHidden,
  prefersReducedMotion,
  resolveFaceClock,
} from './brain-scheduler'

export { prefersReducedMotion } from './brain-scheduler'

import type { FaceBrain, FaceBrainOptions, FaceBrainState, FaceElements } from './brain-types'
import { ACTIVE_FACE_CONFIG, type FaceConfig } from './config'
import type { FaceMood, FacePose } from './moods'

export type {
  FaceBrain,
  FaceBrainOptions,
  FaceBrainState,
  FaceClock,
  FaceElements,
} from './brain-types'

/**
 * Create the single animation source for one AgentFace DOM instance.
 *
 * Uses frame-rate-independent exponential ease-out with zero overshoot,
 * sleeps with no active rAF loop once settled, and stops completely while
 * the document is hidden or prefers-reduced-motion is active.
 */
export function createFaceBrain(elements: FaceElements, options: FaceBrainOptions = {}): FaceBrain {
  const clock = resolveFaceClock(options)

  let config: FaceConfig = options.config ?? ACTIVE_FACE_CONFIG
  let size: 'md' | 'sm' = options.size ?? 'md'
  let mood: FaceMood = options.mood ?? 'idle'
  let stepIndex: number | undefined = options.stepIndex
  let reducedMotion = options.reducedMotion ?? prefersReducedMotion()
  let paused = false
  let started = false
  let destroyed = false

  let current = clonePose(config.moods[mood])
  let pointer: { x: number; y: number } | null = null
  let lookTarget: { x: number; y: number } | null = null

  let simNowMs = clock.now()
  let moodStartMs = simNowMs
  let lastTickMs = simNowMs

  const events: AutonomousState = {
    blinkPhase: 'none',
    blinkEndsAt: 0,
    nextBlinkAt: simNowMs + nextBlinkInterval(),
    driftOffset: { x: 0, y: 0 },
    nextDriftAt: simNowMs + nextDriftInterval(),
    curiousEndsAt: 0,
    curiousSide: 1,
  }

  let squashEndsAt = 0
  let stepPulseEndsAt = 0

  /** Synchronize simulation time forward with the injected clock without rewinding. */
  function syncNow(): void {
    if (started) {
      simNowMs = Math.max(simNowMs, clock.now())
    }
  }

  function nextBlinkInterval(): number {
    return sampleInterval(config.motion.blinkMinMs, config.motion.blinkMaxMs, () => clock.random())
  }

  function nextDriftInterval(): number {
    return sampleInterval(config.motion.driftMinMs, config.motion.driftMaxMs, () => clock.random())
  }

  const {
    cancelPendingFrame,
    cancelWakeTimer,
    scheduleNextFrame,
    scheduleSleepWake,
    hasPendingFrame,
  } = createFaceScheduler(clock, {
    canSchedule: () => started && !destroyed && !paused && !reducedMotion && !isHidden(),
    syncNow,
    nextWakeAt: () => {
      const candidates: number[] = []
      if (allowsBlink(mood)) candidates.push(events.nextBlinkAt)
      if (mood === 'idle' && !pointer) candidates.push(events.nextDriftAt)
      return candidates
    },
    now: () => simNowMs,
    onWake: () => {
      simNowMs = Math.max(simNowMs, clock.now())
      lastTickMs = simNowMs
      advanceAutonomousEvents(simNowMs)
    },
    tick,
  })

  /** Compute the target from the current simulation state. */
  function computeTarget(nowMs: number): FacePose {
    return computeFaceTarget(nowMs, {
      elements,
      config,
      size,
      mood,
      stepIndex,
      reducedMotion,
      moodStartMs,
      pointer,
      lookTarget,
      ...events,
      squashEndsAt,
      stepPulseEndsAt,
    })
  }

  /** Apply the current pose with the current configuration. */
  function applyDom(): void {
    applyFaceDom(elements, current, config)
  }

  /** True when current pose matches target within epsilon and no impulse is pending. */
  function isSettledAt(target: FacePose, nowMs: number): boolean {
    if (isContinuousMood(mood) && !reducedMotion) return false
    if (events.blinkPhase !== 'none') return false
    if (nowMs < events.curiousEndsAt || nowMs < squashEndsAt || nowMs < stepPulseEndsAt)
      return false
    return posesNear(current, target)
  }

  /** Advance autonomous blink/drift timers up to `nowMs`. */
  function advanceAutonomousEvents(nowMs: number): void {
    advanceFaceEvents(
      events,
      nowMs,
      reducedMotion,
      mood,
      pointer,
      config,
      () => clock.random(),
      nextBlinkInterval,
      nextDriftInterval,
    )
  }

  /** Integrate the pose for `dtMs` at simulation time `simNowMs`. */
  function integrate(dtMs: number): void {
    if (reducedMotion) {
      current = computeTarget(simNowMs)
      applyDom()
      return
    }

    advanceAutonomousEvents(simNowMs)
    const target = computeTarget(simNowMs)
    integrateFacePose(
      current,
      target,
      dtMs,
      config.motion.easeRate,
      events.blinkPhase,
      mood,
      simNowMs < squashEndsAt,
    )

    applyDom()
  }

  /** Wake the animation loop (or snap immediately under reduced motion). */
  function wake(): void {
    if (destroyed) return
    syncNow()
    if (reducedMotion) {
      cancelPendingFrame()
      cancelWakeTimer()
      current = computeTarget(simNowMs)
      applyDom()
      return
    }
    if (paused || isHidden()) {
      cancelPendingFrame()
      cancelWakeTimer()
      return
    }
    cancelWakeTimer()
    if (started) {
      lastTickMs = simNowMs
      scheduleNextFrame()
    }
  }

  /** Handle browser tab visibility transitions. */
  function onVisibilityChange(): void {
    if (isHidden()) {
      cancelPendingFrame()
      cancelWakeTimer()
      return
    }
    if (started && !destroyed && !paused && !reducedMotion) {
      simNowMs = Math.max(simNowMs, clock.now())
      lastTickMs = simNowMs
      if (events.nextBlinkAt <= simNowMs) events.nextBlinkAt = simNowMs + nextBlinkInterval()
      if (events.nextDriftAt <= simNowMs) events.nextDriftAt = simNowMs + nextDriftInterval()
      const target = computeTarget(simNowMs)
      if (!isSettledAt(target, simNowMs)) {
        scheduleNextFrame()
      } else {
        scheduleSleepWake()
      }
    }
  }

  /** Advance simulation by an explicit delta in milliseconds. */
  function step(dtMs: number): void {
    if (destroyed || dtMs < 0) return
    simNowMs += dtMs
    lastTickMs = simNowMs
    integrate(dtMs)
  }

  /** Advance simulation to absolute timestamp `nowMs`. */
  function tick(nowMs: number): void {
    if (destroyed) return
    const effectiveNow = Math.max(simNowMs, nowMs)
    const dtMs = Math.max(0, Math.min(100, effectiveNow - lastTickMs))
    simNowMs = effectiveNow
    lastTickMs = effectiveNow
    integrate(dtMs)

    const target = computeTarget(simNowMs)
    if (isSettledAt(target, simNowMs)) {
      cancelPendingFrame()
      scheduleSleepWake()
      return
    }
    scheduleNextFrame()
  }

  /** Start observing visibility and running the brain loop. */
  function start(): void {
    if (started || destroyed) return
    started = true
    simNowMs = clock.now()
    lastTickMs = simNowMs
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    if (reducedMotion) {
      current = computeTarget(simNowMs)
      applyDom()
      return
    }
    applyDom()
    if (!paused && !isHidden()) {
      if (isContinuousMood(mood)) {
        scheduleNextFrame()
      } else {
        scheduleSleepWake()
      }
    }
  }

  /** Stop all frames, timers, and listeners permanently. */
  function destroy(): void {
    if (destroyed) return
    destroyed = true
    cancelPendingFrame()
    cancelWakeTimer()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }

  const controls = createFaceControls(
    {
      get destroyed() {
        return destroyed
      },
      get mood() {
        return mood
      },
      set mood(value) {
        mood = value
      },
      get stepIndex() {
        return stepIndex
      },
      set stepIndex(value) {
        stepIndex = value
      },
      set moodStartMs(value: number) {
        moodStartMs = value
      },
      get simNowMs() {
        return simNowMs
      },
      get size() {
        return size
      },
      set size(value) {
        size = value
      },
      get config() {
        return config
      },
      set config(value) {
        config = value
      },
      get reducedMotion() {
        return reducedMotion
      },
      set reducedMotion(value) {
        reducedMotion = value
      },
      get paused() {
        return paused
      },
      set paused(value) {
        paused = value
      },
      get pointer() {
        return pointer
      },
      set pointer(value) {
        pointer = value
      },
      set lookTarget(value: { x: number; y: number } | null) {
        lookTarget = value
      },
      set squashEndsAt(value: number) {
        squashEndsAt = value
      },
      set stepPulseEndsAt(value: number) {
        stepPulseEndsAt = value
      },
      events,
    },
    {
      syncNow,
      nextBlinkInterval,
      nextDriftInterval,
      cancelPendingFrame,
      cancelWakeTimer,
      snap: () => {
        current = computeTarget(simNowMs)
        applyDom()
      },
      wake,
    },
  )

  /** Return a diagnostic snapshot of the current brain state. */
  function getState(): FaceBrainState {
    const target = computeTarget(simNowMs)
    return {
      mood,
      stepIndex,
      reducedMotion,
      sleeping: !hasPendingFrame() && isSettledAt(target, simNowMs),
      running: hasPendingFrame(),
      hidden: isHidden(),
      pose: clonePose(current),
    }
  }

  return {
    start,
    destroy,
    ...controls,
    step,
    tick,
    getState,
  }
}
