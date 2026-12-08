import type { AutonomousState } from './brain-events'
import type { FaceConfig } from './config'
import type { FaceMood } from './moods'

interface ControlState {
  destroyed: boolean
  mood: FaceMood
  stepIndex: number | undefined
  moodStartMs: number
  simNowMs: number
  size: 'md' | 'sm'
  config: FaceConfig
  reducedMotion: boolean
  paused: boolean
  pointer: { x: number; y: number } | null
  lookTarget: { x: number; y: number } | null
  squashEndsAt: number
  stepPulseEndsAt: number
  events: AutonomousState
}

interface ControlHooks {
  syncNow: () => void
  nextBlinkInterval: () => number
  nextDriftInterval: () => number
  cancelPendingFrame: () => void
  cancelWakeTimer: () => void
  snap: () => void
  wake: () => void
}

/** Public controls, operating on the composition point's live state. */
export function createFaceControls(state: ControlState, hooks: ControlHooks) {
  function setMood(nextMood: FaceMood, opts?: { stepIndex?: number | undefined }): void {
    if (state.destroyed) return
    hooks.syncNow()
    const prevMood = state.mood
    const prevStep = state.stepIndex
    state.mood = nextMood
    state.stepIndex = opts?.stepIndex
    if (prevMood !== nextMood) {
      state.moodStartMs = state.simNowMs
      state.events.blinkPhase = 'none'
      state.events.curiousEndsAt = 0
      if (nextMood === 'idle') {
        if (state.events.nextBlinkAt <= state.simNowMs)
          state.events.nextBlinkAt = state.simNowMs + hooks.nextBlinkInterval()
        if (state.events.nextDriftAt <= state.simNowMs)
          state.events.nextDriftAt = state.simNowMs + hooks.nextDriftInterval()
      }
    }
    if (
      nextMood === 'working' &&
      typeof state.stepIndex === 'number' &&
      state.stepIndex !== prevStep &&
      !state.reducedMotion
    ) {
      state.stepPulseEndsAt = state.simNowMs + 90
    }
    if (state.reducedMotion) {
      hooks.snap()
      return
    }
    hooks.wake()
  }

  function setSize(nextSize: 'md' | 'sm'): void {
    if (state.destroyed || state.size === nextSize) return
    state.size = nextSize
    if (state.reducedMotion) hooks.snap()
    else hooks.wake()
  }

  function setConfig(nextConfig: FaceConfig): void {
    if (state.destroyed || state.config === nextConfig) return
    state.config = nextConfig
    if (state.reducedMotion) hooks.snap()
    else hooks.wake()
  }

  function setPointer(x: number, y: number): void {
    if (state.destroyed) return
    state.pointer = { x, y }
    if (!state.reducedMotion && state.mood === 'idle') hooks.wake()
  }

  function clearPointer(): void {
    if (state.destroyed || !state.pointer) return
    state.pointer = null
    if (!state.reducedMotion && state.mood === 'idle') hooks.wake()
  }

  function setLookTarget(point: { x: number; y: number } | null): void {
    if (state.destroyed) return
    state.lookTarget = point
    if (!state.reducedMotion && state.mood === 'listening') hooks.wake()
  }

  function setReducedMotion(reduced: boolean): void {
    if (state.destroyed || state.reducedMotion === reduced) return
    state.reducedMotion = reduced
    if (reduced) {
      state.events.blinkPhase = 'none'
      state.events.curiousEndsAt = 0
      state.squashEndsAt = 0
      state.stepPulseEndsAt = 0
      hooks.cancelPendingFrame()
      hooks.cancelWakeTimer()
      hooks.snap()
    } else {
      hooks.wake()
    }
  }

  function setPaused(nextPaused: boolean): void {
    if (state.destroyed || state.paused === nextPaused) return
    state.paused = nextPaused
    if (state.paused) {
      hooks.cancelPendingFrame()
      hooks.cancelWakeTimer()
    } else {
      hooks.wake()
    }
  }

  function triggerSquash(): void {
    if (state.reducedMotion || state.destroyed) return
    hooks.syncNow()
    state.squashEndsAt = state.simNowMs + 90
    hooks.wake()
  }

  return {
    setMood,
    setSize,
    setConfig,
    setPointer,
    clearPointer,
    setLookTarget,
    setReducedMotion,
    setPaused,
    triggerSquash,
  }
}
