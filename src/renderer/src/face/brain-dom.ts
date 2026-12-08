import type { FaceElements } from './brain'
import type { FaceConfig } from './config'
import type { EyeShape, FacePose } from './moods'

const EPSILON = 0.005

/** True when two numbers match within settling epsilon. */
export function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPSILON
}

/** Format a numeric CSS value to 3 decimal places without trailing noise. */
function fmt(value: number): string {
  const rounded = Math.round(value * 1000) / 1000
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

/** Apply CSS inline styles directly to the face box and eye elements. */
export function applyFaceDom(elements: FaceElements, current: FacePose, config: FaceConfig): void {
  /** Map an EyeShape and optional pose radius override to a CSS border-radius value. */
  const borderRadiusFor = (shape: EyeShape, poseRadius?: number): string => {
    if (shape === 'flat') return '1px'
    if (shape === 'arc') return '99px 99px 4px 4px'
    if (shape === 'chevron') return '2px'
    if (typeof poseRadius === 'number') return `${fmt(poseRadius)}px`
    return `${fmt(config.eyes.radius)}px`
  }

  elements.leftEye.dataset.shape = current.eyeShape
  elements.rightEye.dataset.shape = current.eyeShape
  elements.leftEye.style.borderRadius = borderRadiusFor(current.eyeShape, current.leftEyeRadius)
  elements.rightEye.style.borderRadius = borderRadiusFor(current.eyeShape, current.rightEyeRadius)

  elements.leftEye.style.transform =
    `translate(${fmt(current.lookX)}px, ${fmt(current.lookY + current.leftEyeOffsetY)}px) ` +
    `rotate(${fmt(current.leftEyeRotateDeg)}deg) ` +
    `scale(${fmt(current.leftEyeScaleX)}, ${fmt(current.leftEyeScaleY)})`
  elements.rightEye.style.transform =
    `translate(${fmt(current.lookX)}px, ${fmt(current.lookY + current.rightEyeOffsetY)}px) ` +
    `rotate(${fmt(current.rightEyeRotateDeg)}deg) ` +
    `scale(${fmt(current.rightEyeScaleX)}, ${fmt(current.rightEyeScaleY)})`

  const isBoxIdentity =
    near(current.boxScaleX, 1) && near(current.boxScaleY, 1) && near(current.tiltDeg, 0)
  elements.box.style.transform = isBoxIdentity
    ? ''
    : `scale(${fmt(current.boxScaleX)}, ${fmt(current.boxScaleY)}) rotate(${fmt(current.tiltDeg)}deg)`
}
