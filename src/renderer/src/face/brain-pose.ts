import type { FaceElements } from './brain'
import { near } from './brain-dom'
import type { FaceConfig } from './config'
import type { FaceMood, FacePose } from './moods'

type Point = { x: number; y: number }

/** Clone a pose object so mutations stay local. */
export function clonePose(pose: FacePose): FacePose {
  return { ...pose }
}

const EPSILON = 0.005

/** Exponential ease-out toward target with zero overshoot. */
function easeOut(current: number, target: number, speedPerSec: number, dtMs: number): number {
  if (dtMs <= 0) return current
  const factor = 1 - Math.exp((-speedPerSec * dtMs) / 1000)
  const next = current + (target - current) * factor
  return Math.abs(target - next) < EPSILON ? target : next
}

/** Integrate a pose in place, preserving optional eye radius semantics. */
export function integrateFacePose(
  current: FacePose,
  target: FacePose,
  dtMs: number,
  baseRate: number,
  blinkPhase: PoseInputs['blinkPhase'],
  mood: FaceMood,
  squashing: boolean,
): void {
  current.eyeShape = target.eyeShape
  if (target.leftEyeRadius !== undefined) {
    current.leftEyeRadius = target.leftEyeRadius
  } else {
    Reflect.deleteProperty(current, 'leftEyeRadius')
  }
  if (target.rightEyeRadius !== undefined) {
    current.rightEyeRadius = target.rightEyeRadius
  } else {
    Reflect.deleteProperty(current, 'rightEyeRadius')
  }

  const eyeSpeed = blinkPhase !== 'none' ? baseRate * 2.2 : baseRate * 1.15
  const gazeSpeed = mood === 'reading' ? baseRate * 1.4 : baseRate
  const boxSpeed = squashing ? baseRate * 2 : baseRate
  const tiltSpeed = baseRate * 0.85

  current.lookX = easeOut(current.lookX, target.lookX, gazeSpeed, dtMs)
  current.lookY = easeOut(current.lookY, target.lookY, gazeSpeed, dtMs)
  current.leftEyeScaleX = easeOut(
    current.leftEyeScaleX,
    target.leftEyeScaleX,
    baseRate * 1.15,
    dtMs,
  )
  current.leftEyeScaleY = easeOut(current.leftEyeScaleY, target.leftEyeScaleY, eyeSpeed, dtMs)
  current.rightEyeScaleX = easeOut(
    current.rightEyeScaleX,
    target.rightEyeScaleX,
    baseRate * 1.15,
    dtMs,
  )
  current.rightEyeScaleY = easeOut(current.rightEyeScaleY, target.rightEyeScaleY, eyeSpeed, dtMs)
  current.leftEyeRotateDeg = easeOut(
    current.leftEyeRotateDeg,
    target.leftEyeRotateDeg,
    baseRate,
    dtMs,
  )
  current.rightEyeRotateDeg = easeOut(
    current.rightEyeRotateDeg,
    target.rightEyeRotateDeg,
    baseRate,
    dtMs,
  )
  current.leftEyeOffsetY = easeOut(current.leftEyeOffsetY, target.leftEyeOffsetY, baseRate, dtMs)
  current.rightEyeOffsetY = easeOut(current.rightEyeOffsetY, target.rightEyeOffsetY, baseRate, dtMs)
  current.boxScaleX = easeOut(current.boxScaleX, target.boxScaleX, boxSpeed, dtMs)
  current.boxScaleY = easeOut(current.boxScaleY, target.boxScaleY, boxSpeed, dtMs)
  current.tiltDeg = easeOut(current.tiltDeg, target.tiltDeg, tiltSpeed, dtMs)
}

/** True when the pose channels match within settling epsilon. */
export function posesNear(current: FacePose, target: FacePose): boolean {
  return (
    near(current.lookX, target.lookX) &&
    near(current.lookY, target.lookY) &&
    near(current.leftEyeScaleX, target.leftEyeScaleX) &&
    near(current.leftEyeScaleY, target.leftEyeScaleY) &&
    near(current.rightEyeScaleX, target.rightEyeScaleX) &&
    near(current.rightEyeScaleY, target.rightEyeScaleY) &&
    near(current.leftEyeRotateDeg, target.leftEyeRotateDeg) &&
    near(current.rightEyeRotateDeg, target.rightEyeRotateDeg) &&
    near(current.leftEyeOffsetY, target.leftEyeOffsetY) &&
    near(current.rightEyeOffsetY, target.rightEyeOffsetY) &&
    near(current.boxScaleX, target.boxScaleX) &&
    near(current.boxScaleY, target.boxScaleY) &&
    near(current.tiltDeg, target.tiltDeg) &&
    current.eyeShape === target.eyeShape
  )
}

/** Inputs to the target-pose calculation at one simulation instant. */
export interface PoseInputs {
  elements: FaceElements
  config: FaceConfig
  size: 'md' | 'sm'
  mood: FaceMood
  stepIndex: number | undefined
  reducedMotion: boolean
  moodStartMs: number
  pointer: Point | null
  lookTarget: Point | null
  driftOffset: Point
  curiousEndsAt: number
  curiousSide: number
  blinkPhase: 'none' | 'closing' | 'opening'
  squashEndsAt: number
  stepPulseEndsAt: number
}

/** Compute eye offset toward a viewport coordinate, bounded by proximity if configured. */
function vectorToPoint(
  point: Point,
  respectRadius: boolean,
  { elements, config, size }: PoseInputs,
): { x: number; y: number; tilt: number } | null {
  const rect = elements.box.getBoundingClientRect()
  const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  const dx = point.x - center.x
  const dy = point.y - center.y
  const dist = Math.hypot(dx, dy)
  const radius = config.motion.pointerRangePx
  if (respectRadius && dist > radius) return null
  if (dist === 0) return { x: 0, y: 0, tilt: 0 }
  const base = config.motion.pointerMaxOffset
  const travel = size === 'sm' ? base * 0.75 : base
  const strength = respectRadius
    ? Math.min(1, dist / 120) * (1 - (dist / radius) * 0.25)
    : Math.min(1, dist / 80)
  const ux = dx / dist
  const uy = dy / dist
  return { x: ux * travel * strength, y: uy * travel * strength, tilt: ux * 2.5 * strength }
}

/** Compute the target pose for the given simulation timestamp. */
export function computeFaceTarget(nowMs: number, inputs: PoseInputs): FacePose {
  const {
    config,
    size,
    mood,
    stepIndex,
    reducedMotion,
    moodStartMs,
    pointer,
    lookTarget,
    driftOffset,
    curiousEndsAt,
    curiousSide,
    blinkPhase,
    squashEndsAt,
    stepPulseEndsAt,
  } = inputs
  const base = config.moods[mood]
  const scale = size === 'sm' ? 0.75 : 1
  const target: FacePose = {
    ...base,
    lookX: base.lookX * scale,
    lookY: base.lookY * scale,
    leftEyeOffsetY: base.leftEyeOffsetY * scale,
    rightEyeOffsetY: base.rightEyeOffsetY * scale,
  }

  if (reducedMotion) {
    if (mood === 'working' && typeof stepIndex === 'number') {
      const clamped = Math.max(0, Math.min(4, stepIndex))
      target.lookY = (-0.6 + clamped * 0.65) * scale
    }
    return target
  }

  const elapsed = Math.max(0, nowMs - moodStartMs)

  if (mood === 'idle') {
    if (pointer) {
      const vec = vectorToPoint(pointer, true, inputs)
      if (vec) {
        target.lookX = vec.x
        target.lookY = vec.y
        target.tiltDeg = vec.tilt
      } else {
        target.lookX = driftOffset.x * scale
        target.lookY = driftOffset.y * scale
      }
    } else {
      target.lookX = driftOffset.x * scale
      target.lookY = driftOffset.y * scale
    }

    if (nowMs < curiousEndsAt && !pointer) {
      target.tiltDeg = curiousSide * 6
      target.lookX = curiousSide * 2.1 * scale
      target.lookY = -0.7 * scale
      if (curiousSide > 0) {
        target.leftEyeScaleY = 0.78
        target.rightEyeScaleY = 1.15
        target.leftEyeOffsetY = 0.8 * scale
        target.rightEyeOffsetY = -0.8 * scale
      } else {
        target.leftEyeScaleY = 1.15
        target.rightEyeScaleY = 0.78
        target.leftEyeOffsetY = -0.8 * scale
        target.rightEyeOffsetY = 0.8 * scale
      }
    }
  } else if (mood === 'listening') {
    if (lookTarget) {
      const vec = vectorToPoint(lookTarget, false, inputs)
      if (vec) {
        target.lookX = vec.x
        target.lookY = vec.y
        target.tiltDeg = vec.tilt + 2
      }
    }
  } else if (mood === 'thinking') {
    const phase = (elapsed % 2800) / 2800
    target.lookX = (-2.2 + Math.sin(phase * Math.PI * 2) * 0.8) * scale
    target.lookY = -2.5 * scale
    target.tiltDeg = -6 + Math.sin(phase * Math.PI * 2) * 2
  } else if (mood === 'reading') {
    const linePeriod = 1100
    const lineIdx = Math.floor(elapsed / linePeriod) % 3
    const lineProgress = (elapsed % linePeriod) / linePeriod
    target.lookX = (-2.2 + lineProgress * 4.4) * scale
    target.lookY = (-0.6 + lineIdx * 0.9) * scale
  } else if (mood === 'working') {
    const wave = 0.5 - 0.5 * Math.cos((elapsed / 650) * Math.PI * 2)
    target.boxScaleX = 1 + 0.03 * wave
    target.boxScaleY = 1 - 0.03 * wave
    if (typeof stepIndex === 'number') {
      const clamped = Math.max(0, Math.min(4, stepIndex))
      target.lookX = (clamped % 2 === 0 ? -0.9 : 0.9) * scale
      target.lookY = (-0.6 + clamped * 0.65) * scale
    }
  }

  if (blinkPhase === 'closing') {
    target.leftEyeScaleY = 0.08
    target.rightEyeScaleY = 0.08
  }
  if (nowMs < squashEndsAt) {
    target.boxScaleX = 1.14
    target.boxScaleY = 0.84
  } else if (nowMs < stepPulseEndsAt) {
    target.boxScaleX = 1.06
    target.boxScaleY = 0.94
  }
  return target
}
