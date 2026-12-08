import type { FaceConfig } from './config'
import type { FaceMood } from './moods'

const BLINK_CLOSE_MS = 75
const BLINK_OPEN_MS = 95
const CURIOUS_HOLD_MS = 1200

/** True when the current mood produces continuous motion over time. */
export function isContinuousMood(mood: FaceMood): boolean {
  return mood === 'thinking' || mood === 'reading' || mood === 'working'
}

/** True when the current mood supports autonomous blinking. */
export function allowsBlink(mood: FaceMood): boolean {
  return mood !== 'blocked' && mood !== 'done'
}

/** Sample a delay between the configured bounds. */
export function sampleInterval(min: number, max: number, random: () => number): number {
  return min + random() * (max - min)
}

export interface AutonomousState {
  blinkPhase: 'none' | 'closing' | 'opening'
  blinkEndsAt: number
  nextBlinkAt: number
  driftOffset: { x: number; y: number }
  nextDriftAt: number
  curiousEndsAt: number
  curiousSide: number
}

/** Advance autonomous blink/drift timers up to `nowMs`. */
export function advanceFaceEvents(
  state: AutonomousState,
  nowMs: number,
  reducedMotion: boolean,
  mood: FaceMood,
  pointer: { x: number; y: number } | null,
  config: FaceConfig,
  random: () => number,
  nextBlinkInterval: () => number,
  nextDriftInterval: () => number,
): void {
  if (reducedMotion) return

  if (state.blinkPhase === 'closing' && nowMs >= state.blinkEndsAt) {
    state.blinkPhase = 'opening'
    state.blinkEndsAt = nowMs + BLINK_OPEN_MS
  } else if (state.blinkPhase === 'opening' && nowMs >= state.blinkEndsAt) {
    state.blinkPhase = 'none'
    state.nextBlinkAt = nowMs + nextBlinkInterval()
  }

  if (state.blinkPhase === 'none' && allowsBlink(mood) && nowMs >= state.nextBlinkAt) {
    state.blinkPhase = 'closing'
    state.blinkEndsAt = nowMs + BLINK_CLOSE_MS
  }

  if (mood === 'idle' && !pointer && nowMs >= state.nextDriftAt) {
    const r1 = random()
    const r2 = random()
    const r3 = random()
    if (r1 < 0.3) {
      state.driftOffset = { x: 0, y: 0 }
    } else {
      state.driftOffset = { x: (r1 - 0.5) * 3.8, y: (r2 - 0.5) * 2.4 }
    }
    if (r3 < config.motion.curiousChance) {
      state.curiousSide = r2 >= 0.5 ? 1 : -1
      state.curiousEndsAt = nowMs + CURIOUS_HOLD_MS
    }
    state.nextDriftAt = nowMs + nextDriftInterval()
  }
}
