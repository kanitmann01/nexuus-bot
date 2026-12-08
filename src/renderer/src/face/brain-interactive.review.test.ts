// Independent review (slice B2 of #106): the interactive wake, visibility, pause and reduced-motion paths of
// the brain, and the store's pending-done paths, that the ported suite leaves uncovered (brain.ts 553-565,
// 692-760; store.ts 257-258, 313-314). Written from the behaviour the source documents, not the code.
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFaceBrain, type FaceClock } from './brain'
import { FACE_PRESETS } from './config'
import { DONE_DURATION_MS } from './moods'
import {
  actions,
  claimWait,
  getSnapshot,
  listFaceActivities,
  releaseWait,
  resetFaceStore,
} from './store'
import { useFaceActivity } from './useFaceActivity'

function sched() {
  let now = 0
  let id = 1
  const frames = new Map<number, (n: number) => void>()
  const timers = new Map<number, { at: number; cb: () => void }>()
  const clock: FaceClock = {
    now: () => now,
    requestFrame: (cb) => {
      frames.set(id, cb)
      return id++
    },
    cancelFrame: (n) => void frames.delete(n),
    setTimer: (cb, ms) => {
      timers.set(id, { at: now + ms, cb })
      return id++
    },
    clearTimer: (n) => void timers.delete(n),
    random: () => 0.5,
  }
  return {
    clock,
    frames: () => frames.size,
    timers: () => timers.size,
    advance(ms: number) {
      now += ms
      for (const [k, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(k)
          t.cb()
        }
      }
    },
    flush(max = 200) {
      let n = 0
      while (frames.size > 0 && n < max) {
        const batch = [...frames]
        frames.clear()
        now += 16
        for (const [, cb] of batch) {
          cb(now)
          n += 1
        }
      }
    },
  }
}

function dom() {
  const box = document.createElement('span')
  const leftEye = document.createElement('span')
  const rightEye = document.createElement('span')
  box.append(leftEye, rightEye)
  document.body.appendChild(box)
  box.getBoundingClientRect = () =>
    ({
      left: 20,
      top: 20,
      right: 52,
      bottom: 52,
      width: 32,
      height: 32,
      x: 20,
      y: 20,
      toJSON: () => ({}),
    }) as DOMRect
  return { box, leftEye, rightEye }
}

function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  document.body.innerHTML = ''
  cleanup()
})

describe('brain: visibility', () => {
  it('hiding the tab cancels frame and timer; showing resumes the right scheduler per mood', () => {
    const s = sched()
    const brain = createFaceBrain(dom(), { clock: s.clock, reducedMotion: false, mood: 'working' })
    brain.start()
    expect(s.frames()).toBe(1)
    setVisibility('hidden')
    expect(s.frames()).toBe(0)
    expect(s.timers()).toBe(0)
    expect(brain.getState().hidden).toBe(true)
    // Nothing wakes a hidden face: not a mood change, not a pointer.
    brain.setMood('thinking')
    brain.setSize('sm')
    expect(s.frames() + s.timers()).toBe(0)
    s.advance(60_000)
    setVisibility('visible')
    expect(s.frames()).toBe(1) // continuous mood resumes with a frame
    brain.destroy()

    const s2 = sched()
    const idle = createFaceBrain(dom(), { clock: s2.clock, reducedMotion: false, mood: 'idle' })
    idle.start()
    expect(s2.timers()).toBe(1) // parked: sleep timer only
    expect(s2.frames()).toBe(0)
    setVisibility('hidden')
    expect(s2.timers()).toBe(0)
    s2.advance(120_000) // long absence: blink/drift deadlines now in the past
    setVisibility('visible')
    // Deadlines are re-based on return, not fired as a burst.
    expect(s2.frames() + s2.timers()).toBeGreaterThan(0)
    s2.flush()
    expect(idle.getState().running).toBe(false)
    idle.destroy()
  })

  it('a destroyed brain ignores visibility changes (listener removed)', () => {
    const s = sched()
    const brain = createFaceBrain(dom(), { clock: s.clock, reducedMotion: false, mood: 'working' })
    brain.start()
    brain.destroy()
    setVisibility('hidden')
    setVisibility('visible')
    expect(s.frames() + s.timers()).toBe(0)
  })
})

describe('brain: pause', () => {
  it('pausing cancels scheduling and blocks every waker; resuming restarts it', () => {
    const s = sched()
    const brain = createFaceBrain(dom(), { clock: s.clock, reducedMotion: false, mood: 'working' })
    brain.start()
    brain.setPaused(true)
    expect(s.frames() + s.timers()).toBe(0)
    brain.setMood('reading')
    brain.setPointer(10, 10)
    brain.setLookTarget({ x: 5, y: 5 })
    expect(s.frames() + s.timers()).toBe(0)
    brain.setPaused(true) // idempotent
    brain.setPaused(false)
    expect(s.frames()).toBe(1)
    brain.destroy()
  })

  it('starting paused schedules nothing until resumed', () => {
    const s = sched()
    const brain = createFaceBrain(dom(), { clock: s.clock, reducedMotion: false, mood: 'working' })
    brain.setPaused(true)
    brain.start()
    expect(s.frames() + s.timers()).toBe(0)
    brain.setPaused(false)
    expect(s.frames()).toBe(1)
    brain.destroy()
  })
})

describe('brain: reduced motion, toggled live', () => {
  it('turning it on freezes the pose and cancels everything; turning it off wakes again', () => {
    const s = sched()
    const els = dom()
    const brain = createFaceBrain(els, { clock: s.clock, reducedMotion: false, mood: 'working' })
    brain.start()
    s.flush(5)
    brain.setReducedMotion(true)
    expect(s.frames() + s.timers()).toBe(0)
    const pose = els.leftEye.style.transform
    const boxPose = els.box.style.transform
    brain.step(750)
    brain.triggerSquash()
    brain.setPointer(300, 300)
    brain.setLookTarget({ x: 1, y: 1 })
    expect(els.leftEye.style.transform).toBe(pose)
    expect(els.box.style.transform).toBe(boxPose)
    expect(s.frames() + s.timers()).toBe(0)
    brain.setReducedMotion(true) // idempotent
    brain.setReducedMotion(false)
    expect(s.frames()).toBe(1)
    brain.destroy()
  })

  it('size and config changes snap immediately and never schedule under reduced motion', () => {
    const s = sched()
    const els = dom()
    const brain = createFaceBrain(els, { clock: s.clock, reducedMotion: true, mood: 'idle' })
    brain.start()
    const before = els.leftEye.style.transform
    brain.setSize('sm')
    expect(brain.getState()).toMatchObject({ reducedMotion: true })
    expect(s.frames() + s.timers()).toBe(0)
    expect(els.leftEye.style.transform).not.toBe('') // applied synchronously
    brain.setSize('sm') // same size: no change
    brain.setSize('md')
    expect(els.leftEye.style.transform).toBe(before)
    brain.destroy()
  })
  it('setConfig under reduced motion re-poses synchronously from the new preset and schedules nothing', () => {
    const s = sched()
    const els = dom()
    const brain = createFaceBrain(els, { clock: s.clock, reducedMotion: true, mood: 'thinking' })
    brain.start()
    const snap = () =>
      [els.box.style.cssText, els.leftEye.style.cssText, els.rightEye.style.cssText].join('|')
    const before = snap()
    brain.setConfig(FACE_PRESETS.pebble)
    expect(s.frames() + s.timers()).toBe(0)
    expect(snap()).not.toBe(before)
    brain.destroy()
  })
})

describe('brain: pointer and look target wake the sleeping face', () => {
  it('pointer wakes an idle face and the eyes move toward it; clearing returns them', () => {
    const s = sched()
    const els = dom()
    const brain = createFaceBrain(els, { clock: s.clock, reducedMotion: false, mood: 'idle' })
    brain.start()
    expect(s.frames()).toBe(0)
    const rest = els.leftEye.style.transform
    brain.setPointer(300, 36) // to the right of the box centre (36,36), inside the 380px range
    expect(s.frames()).toBe(1)
    s.flush()
    const moved = els.leftEye.style.transform
    expect(moved).not.toBe(rest)
    expect(/translate\(([\d.]+)px/.exec(moved)?.[1]).toBeDefined()
    expect(Number(/translate\(([-\d.]+)px/.exec(moved)?.[1])).toBeGreaterThan(0)
    brain.clearPointer()
    expect(s.frames()).toBe(1)
    s.flush()
    expect(Number(/translate\(([-\d.]+)px/.exec(els.leftEye.style.transform)?.[1])).toBeLessThan(
      Number(/translate\(([-\d.]+)px/.exec(moved)?.[1]),
    )
    brain.clearPointer() // nothing to clear: no wake
    expect(s.frames()).toBe(0)
    brain.destroy()
  })

  it('pointer is ignored (no wake) in a non-idle mood; look target wakes only a listening face', () => {
    const s = sched()
    const brain = createFaceBrain(dom(), { clock: s.clock, reducedMotion: false, mood: 'blocked' })
    brain.start()
    s.flush()
    brain.setPointer(300, 36)
    brain.setLookTarget({ x: 300, y: 36 })
    expect(s.frames()).toBe(0)
    brain.setMood('listening')
    s.flush()
    brain.setLookTarget({ x: 300, y: 60 })
    expect(s.frames()).toBe(1)
    brain.destroy()
  })
})

describe('brain: after destroy nothing mutates or schedules', () => {
  it('every setter is a no-op', () => {
    const s = sched()
    const brain = createFaceBrain(dom(), { clock: s.clock, reducedMotion: false, mood: 'idle' })
    brain.start()
    brain.destroy()
    brain.destroy()
    brain.setMood('working')
    brain.setSize('sm')
    brain.setPointer(1, 1)
    brain.clearPointer()
    brain.setLookTarget({ x: 1, y: 1 })
    brain.setReducedMotion(true)
    brain.setPaused(true)
    brain.step(100)
    brain.tick(1000)
    brain.triggerSquash()
    expect(s.frames() + s.timers()).toBe(0)
    expect(brain.getState().mood).toBe('idle')
  })
})

describe('store: pending done after the last claim ends', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetFaceStore()
  })
  afterEach(() => {
    resetFaceStore()
    vi.useRealTimers()
  })
  const end = { done: true, failed: false, quiet: false }
  const claim = (id: string) => claimWait(id, { mood: 'working', label: 'Saving' })

  it('a clean end gives done for DONE_DURATION_MS, then falls back to idle', () => {
    claim('a')
    expect(getSnapshot().mood).toBe('working')
    releaseWait('a', end)
    expect(getSnapshot().mood).toBe('idle') // pending, not yet shown
    vi.advanceTimersByTime(0)
    expect(getSnapshot().mood).toBe('done')
    vi.advanceTimersByTime(DONE_DURATION_MS - 1)
    expect(getSnapshot().mood).toBe('done')
    vi.advanceTimersByTime(1)
    expect(getSnapshot().mood).toBe('idle')
  })

  it('a restart in the same tick cancels the pending done (two re-claims hit the cancel branch)', () => {
    claim('a')
    releaseWait('a', end)
    claim('b') // fresh entry, pending done from a still queued
    claim('c') // joins b's entry: clears the pending timer
    vi.advanceTimersByTime(10)
    expect(getSnapshot().mood).toBe('working')
    expect(listFaceActivities().map((e) => e.mood)).toEqual(['working'])
    vi.advanceTimersByTime(DONE_DURATION_MS * 2)
    expect(getSnapshot().mood).toBe('working')
  })

  it('a restart before the timer keeps the face; releasing the restart without done leaves no done', () => {
    claim('a')
    releaseWait('a', end)
    claim('b')
    vi.advanceTimersByTime(0)
    expect(getSnapshot().mood).toBe('working')
    releaseWait('b', { done: false, failed: false, quiet: false })
    vi.advanceTimersByTime(DONE_DURATION_MS * 2)
    expect(getSnapshot().mood).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)
  })

  it('failed, quiet and not-ended releases never produce done', () => {
    for (const info of [
      { done: true, failed: true, quiet: false },
      { done: false, failed: false, quiet: false },
    ]) {
      claim('x')
      releaseWait('x', info)
      vi.advanceTimersByTime(DONE_DURATION_MS * 2)
      expect(getSnapshot().mood).toBe('idle')
    }
    claimWait('q', { mood: 'working', label: 'Quiet one', quiet: true })
    releaseWait('q', end)
    vi.advanceTimersByTime(DONE_DURATION_MS * 2)
    expect(getSnapshot().mood).toBe('idle')
  })

  it('releasing an unknown or already released claim is a no-op', () => {
    expect(() => releaseWait('ghost', end)).not.toThrow()
    claim('a')
    releaseWait('a', end)
    releaseWait('a', end)
    vi.advanceTimersByTime(0)
    expect(getSnapshot().mood).toBe('done')
  })

  it('resetFaceStore cancels a pending done timer', () => {
    claim('a')
    releaseWait('a', end)
    resetFaceStore()
    vi.advanceTimersByTime(DONE_DURATION_MS * 2)
    expect(getSnapshot().mood).toBe('idle')
  })

  it('a second notifyDone replaces the first hold rather than ending early', () => {
    actions.notifyDone('one')
    vi.advanceTimersByTime(DONE_DURATION_MS - 100)
    actions.notifyDone('two')
    vi.advanceTimersByTime(200) // first timer would have fired here
    expect(getSnapshot()).toMatchObject({ mood: 'done', label: 'two' })
    vi.advanceTimersByTime(DONE_DURATION_MS)
    expect(getSnapshot().mood).toBe('idle')
  })
})

describe('store: pointer wiring', () => {
  it('forwards pointermove, clears on mouseleave, and unwires after the last unsubscribe', () => {
    const seen: Array<{ x: number; y: number } | null> = []
    const off = actions.subscribePointer((p) => seen.push(p))
    expect(seen).toEqual([null])
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 5, clientY: 6 }))
    // jsdom has PointerEvent in recent versions; fall back to a plain Event shape if not.
    if (seen.length === 1) {
      const e = Object.assign(new Event('pointermove'), { clientX: 5, clientY: 6 })
      window.dispatchEvent(e)
    }
    expect(seen.at(-1)).toEqual({ x: 5, y: 6 })
    document.dispatchEvent(new Event('mouseleave'))
    expect(seen.at(-1)).toBeNull()
    off()
    const n = seen.length
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 9, clientY: 9 }))
    document.dispatchEvent(new Event('mouseleave'))
    expect(seen).toHaveLength(n)
    expect(window.__faceStoreUnwirePointer).toBeDefined()
  })
})

function Probe({ active }: { active: boolean }) {
  useFaceActivity({ mood: 'thinking', label: 'x', active })
  return null
}

describe('useFaceActivity: active flag', () => {
  beforeEach(() => resetFaceStore())
  afterEach(() => resetFaceStore())
  it('active=false registers nothing and flipping it adds and removes the activity', () => {
    const { rerender, unmount } = render(createElement(Probe, { active: false }))
    expect(listFaceActivities()).toHaveLength(0)
    act(() => rerender(createElement(Probe, { active: true })))
    expect(getSnapshot().mood).toBe('thinking')
    act(() => rerender(createElement(Probe, { active: false })))
    expect(getSnapshot().mood).toBe('idle')
    act(() => rerender(createElement(Probe, { active: true })))
    unmount()
    expect(getSnapshot().mood).toBe('idle')
  })
})
