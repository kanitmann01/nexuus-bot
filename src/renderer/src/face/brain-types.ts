import type { FaceConfig } from './config'
import type { FaceMood, FacePose } from './moods'

/** Injectable clock and scheduler primitives so tests can drive time deterministically. */
export interface FaceClock {
  now: () => number
  requestFrame?: (cb: (nowMs: number) => void) => number
  cancelFrame?: (id: number) => void
  setTimer?: (cb: () => void, ms: number) => number
  clearTimer?: (id: number) => void
  random?: () => number
}

/** DOM elements controlled directly by the animation brain. */
export interface FaceElements {
  box: HTMLElement
  leftEye: HTMLElement
  rightEye: HTMLElement
}

/** Configuration for createFaceBrain. */
export interface FaceBrainOptions {
  size?: 'md' | 'sm'
  mood?: FaceMood
  stepIndex?: number | undefined
  reducedMotion?: boolean | undefined
  config?: FaceConfig | undefined
  clock?: FaceClock | undefined
}

/** Public snapshot returned by getState for diagnostics and assertions. */
export interface FaceBrainState {
  mood: FaceMood
  stepIndex: number | undefined
  reducedMotion: boolean
  sleeping: boolean
  running: boolean
  hidden: boolean
  pose: FacePose
}

/** Controller interface for driving the face animation brain. */
export interface FaceBrain {
  start: () => void
  destroy: () => void
  setMood: (mood: FaceMood, opts?: { stepIndex?: number | undefined }) => void
  setSize: (size: 'md' | 'sm') => void
  setConfig: (nextConfig: FaceConfig) => void
  setPointer: (x: number, y: number) => void
  clearPointer: () => void
  setLookTarget: (point: { x: number; y: number } | null) => void
  setReducedMotion: (reduced: boolean) => void
  setPaused: (paused: boolean) => void
  triggerSquash: () => void
  step: (dtMs: number) => void
  tick: (nowMs: number) => void
  getState: () => FaceBrainState
}
