// Brain-trace golden for slice B2 of #106: the ported brain (and the store's wait claim) must make
// the same decisions and emit the same poses as v0.1.2 for a scripted, seeded run. The golden is
// generated from the source (see `generator` inside the JSON) and must never be edited or
// regenerated to match a drifted port.
//
// Design (the brain has the seam it needs, so nothing is reduced): `createFaceBrain` takes an
// injectable `FaceClock` (now, requestFrame, cancelFrame, setTimer, clearTimer, random). The shared
// `__fixtures__/brain-trace-driver.ts` supplies a fake frame/timer clock and a seeded random, and
// is the exact file the generator ran against the source. Pose floats are recorded to four
// decimals, the DOM strings exactly. The store has no clock seam (it calls `window.setTimeout`),
// so the wait-claim phases drive it with vitest fake timers instead.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import golden from './__fixtures__/brain-trace.json'
import {
  type GridCell,
  runPoseGrid,
  runScriptedTrace,
  SCRIPT_PHASES,
  TICK_MS,
  type TraceEnv,
  type TraceModules,
  type TraceSample,
} from './__fixtures__/brain-trace-driver'
import { createFaceBrain } from './brain'
import { FACE_PRESET_IDS, FACE_PRESETS } from './config'
import { DONE_DURATION_MS, FACE_MOODS } from './moods'
import { claimWait, getSnapshot, releaseWait, resetFaceStore } from './store'

const mods: TraceModules = {
  createFaceBrain,
  FACE_PRESET_IDS,
  FACE_PRESETS,
  FACE_MOODS,
  DONE_DURATION_MS,
  store: { claimWait, releaseWait, resetFaceStore, getSnapshot },
}

function setVisibility(hidden: boolean): void {
  Object.defineProperty(document, 'visibilityState', {
    value: hidden ? 'hidden' : 'visible',
    configurable: true,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

// The jsdom stand-in for the generator's env: same 32x32 box at (20,20) as the source tests use.
const env: TraceEnv = {
  makeElements: () => {
    const box = document.createElement('span')
    const leftEye = document.createElement('span')
    const rightEye = document.createElement('span')
    box.append(leftEye, rightEye)
    document.body.appendChild(box)
    box.getBoundingClientRect = () => ({
      left: 20,
      top: 20,
      right: 52,
      bottom: 52,
      width: 32,
      height: 32,
      x: 20,
      y: 20,
      toJSON: () => ({}),
    })
    return { box, leftEye, rightEye }
  },
  setHidden: setVisibility,
  advanceStoreTimers: (ms) => {
    vi.advanceTimersByTime(ms)
  },
}

const goldenScripted: TraceSample[] = golden.scripted
const goldenGrid: GridCell[] = golden.grid

let scripted: TraceSample[] = []
let grid: GridCell[] = []

beforeAll(() => {
  vi.useFakeTimers()
  scripted = runScriptedTrace(mods, env, golden.seed)
  grid = runPoseGrid(mods, env, golden.seed)
  vi.useRealTimers()
  setVisibility(false)
  document.body.innerHTML = ''
})

afterEach(() => {
  resetFaceStore()
})

describe('brain trace golden: provenance', () => {
  it('was generated from the pinned source commit', () => {
    expect(golden.sourceSha.startsWith('7e794ae2')).toBe(true)
    expect(golden.sourceSha).toMatch(/^[0-9a-f]{40}$/)
  })

  it('records how it was produced and with which seed', () => {
    expect(golden.generator.command).toContain('gen.mjs')
    expect(golden.generator.command).toContain('brain-trace-driver.ts')
    expect(golden.generator.description.length).toBeGreaterThan(20)
    expect(golden.seed).toBe(1060106)
    expect(golden.tickMs).toBe(TICK_MS)
  })

  it('covers every scripted phase the brief names', () => {
    const phases = SCRIPT_PHASES.map((p) => p.phase)
    for (const needed of [
      'settle-idle',
      'pointer-enter',
      'pointer-leave',
      'click-squash',
      'page-hidden',
      'mood-thinking',
      'wait-claim',
    ]) {
      expect(phases).toContain(needed)
    }
    expect(golden.scriptPhases).toEqual(SCRIPT_PHASES)
  })

  it('has a grid of every preset x every mood x reduced motion on/off', () => {
    expect(goldenGrid).toHaveLength(FACE_PRESET_IDS.length * FACE_MOODS.length * 2)
    expect(golden.gridSampleTicks).toEqual([0, 1, 20, 60])
  })
})

describe('brain trace golden: scripted run', () => {
  for (const { phase } of SCRIPT_PHASES) {
    it(`phase ${phase} matches the source`, () => {
      const want = goldenScripted.filter((s) => s.phase === phase)
      const got = scripted.filter((s) => s.phase === phase)
      expect(want.length).toBeGreaterThan(0)
      expect(got).toEqual(want)
    })
  }

  it('records the same number of samples overall', () => {
    expect(scripted).toHaveLength(goldenScripted.length)
  })

  it('is deterministic: a second run with the same seed is identical', () => {
    vi.useFakeTimers()
    try {
      expect(runScriptedTrace(mods, env, golden.seed)).toEqual(scripted)
    } finally {
      vi.useRealTimers()
      setVisibility(false)
    }
  })
})

describe('brain trace golden: decisions the trace must show (sleep/stop/wake)', () => {
  const inPhase = (phase: string) => scripted.filter((s) => s.phase === phase)

  it('sleeps with only a wake timer while idle and settled, then wakes for drift and blink', () => {
    const idle = inPhase('settle-idle')
    const asleep = idle.filter((s) => s.sleeping)
    expect(asleep.length).toBeGreaterThan(10)
    for (const s of asleep) {
      expect(s.pendingFrames).toBe(0)
      expect(s.pendingTimers).toBe(1)
      expect(s.running).toBe(false)
    }
    expect(idle.some((s) => s.running && s.pendingFrames === 1)).toBe(true)
  })

  it('stops every frame and timer while the page is hidden and resumes when it returns', () => {
    const hidden = inPhase('page-hidden')
    expect(hidden.length).toBeGreaterThan(0)
    for (const s of hidden) {
      expect(s.hidden).toBe(true)
      expect(s.pendingFrames).toBe(0)
      expect(s.pendingTimers).toBe(0)
    }
    const visible = inPhase('page-visible')
    expect(visible.some((s) => s.pendingFrames === 1)).toBe(true)
  })

  it('runs frames for a continuous mood and never sleeps while thinking or working', () => {
    for (const s of [...inPhase('mood-thinking'), ...inPhase('wait-claim')]) {
      expect(s.sleeping).toBe(false)
      expect(s.pendingFrames).toBe(1)
    }
  })

  it('squashes on click even after idle sleep, then settles back to sleep without changing mood', () => {
    const squash = inPhase('click-squash')
    expect(squash.length).toBeGreaterThan(5)
    expect(squash[0]?.pendingFrames).toBe(1)
    expect(squash.some((s) => s.box.includes('scale('))).toBe(true)
    expect(squash.every((s) => s.mood === 'idle')).toBe(true)
    expect(squash.at(-1)?.sleeping).toBe(true)
    expect(squash.at(-1)?.pendingFrames).toBe(0)
  })

  it('lets a store wait claim drive the mood: working, then done, held to the ms, then idle', () => {
    expect(inPhase('wait-claim').every((s) => s.storeMood === 'working')).toBe(true)
    expect(inPhase('wait-release-done').every((s) => s.storeMood === 'done')).toBe(true)
    expect(inPhase('done-held').every((s) => s.storeMood === 'done')).toBe(true)
    expect(inPhase('done-expired-idle').every((s) => s.storeMood === 'idle')).toBe(true)
  })

  it('draws a different run from a different seed (the random source is really used)', () => {
    vi.useFakeTimers()
    try {
      const other = runScriptedTrace(mods, env, golden.seed + 1)
      expect(other).not.toEqual(scripted)
    } finally {
      vi.useRealTimers()
      setVisibility(false)
    }
  })
})

describe('brain trace golden: preset x mood x reduced-motion grid', () => {
  for (const preset of FACE_PRESET_IDS) {
    for (const reducedMotion of [false, true]) {
      it(`${preset} with reducedMotion=${reducedMotion} matches the source for all eight moods`, () => {
        const want = goldenGrid.filter(
          (c) => c.preset === preset && c.reducedMotion === reducedMotion,
        )
        const got = grid.filter((c) => c.preset === preset && c.reducedMotion === reducedMotion)
        expect(want).toHaveLength(FACE_MOODS.length)
        expect(got).toEqual(want)
      })
    }
  }

  it('never schedules a frame or timer under reduced motion', () => {
    const still = grid.filter((c) => c.reducedMotion)
    expect(still.length).toBeGreaterThan(0)
    for (const cell of still) {
      for (const s of cell.samples) {
        expect(s.pendingFrames).toBe(0)
        expect(s.pendingTimers).toBe(0)
        expect(s.running).toBe(false)
      }
    }
  })

  it('holds one still pose per cell under reduced motion', () => {
    for (const cell of grid.filter((c) => c.reducedMotion)) {
      const [first, ...rest] = cell.samples
      for (const s of rest) {
        expect(s.leftEye).toBe(first?.leftEye)
        expect(s.box).toBe(first?.box)
      }
    }
  })
})
