// Independent review of D46 (#106 slice C): `releaseWait` honours `info.quiet` at release time.
// Written from the requirement, against the store only: a wait whose quiet-ness is only known when
// it ends (a failed request) must end with no `done` and no `blocked`, whatever it was claimed with.
import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DONE_DURATION_MS } from './moods'
import { claimWait, getSnapshot, listFaceActivities, releaseWait, resetFaceStore } from './store'

const END = { done: true, failed: false, quiet: false }
const QUIET_END = { done: true, failed: false, quiet: true }
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

/** Every mood across the whole done window; anything but idle is a leak. */
const moodsAcrossWindow = (): string[] => {
  const seen: string[] = [getSnapshot().mood]
  for (const ms of [0, 1, 10, 100, 800, DONE_DURATION_MS]) {
    advance(ms)
    seen.push(getSnapshot().mood)
  }
  return seen
}

beforeEach(() => {
  vi.useFakeTimers()
  resetFaceStore()
})
afterEach(() => {
  resetFaceStore()
  vi.useRealTimers()
})

describe('releaseWait quiet at release time (D46)', () => {
  it('control: an unquiet claim released unquiet DOES flash done (the tests below can fail)', () => {
    claimWait('a', { mood: 'working', label: 'Reading', quiet: false })
    releaseWait('a', END)
    expect(moodsAcrossWindow()).toContain('done')
  })

  it('a claim created quiet:false and released quiet:true makes no done and no blocked', () => {
    claimWait('a', { mood: 'working', label: 'Reading', quiet: false })
    expect(getSnapshot().mood).toBe('working')
    releaseWait('a', QUIET_END)
    const seen = moodsAcrossWindow()
    expect(seen).not.toContain('done')
    expect(seen).not.toContain('blocked')
    expect(seen.every((m) => m === 'idle')).toBe(true)
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a claim created quiet:true and released quiet:true behaves the same', () => {
    claimWait('a', { mood: 'working', label: 'Reading', quiet: true })
    releaseWait('a', QUIET_END)
    const seen = moodsAcrossWindow()
    expect(seen).not.toContain('done')
    expect(seen).not.toContain('blocked')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a claim created quiet:true and released unquiet still ends silently (claim-time quiet is kept)', () => {
    // Quiet at claim time alone is the oracle's behaviour: entry.quiet stays true, no done.
    claimWait('a', { mood: 'working', label: 'Reading', quiet: true })
    releaseWait('a', END)
    expect(moodsAcrossWindow()).not.toContain('done')
  })

  it('quiet with done:false (an unmount) is also silent', () => {
    claimWait('a', { mood: 'working', label: 'Reading', quiet: false })
    releaseWait('a', { done: false, failed: false, quiet: true })
    expect(moodsAcrossWindow().every((m) => m === 'idle')).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not leak quiet into the next wait with the same label', () => {
    claimWait('a', { mood: 'working', label: 'Reading', quiet: false })
    releaseWait('a', QUIET_END)
    advance(DONE_DURATION_MS)
    claimWait('b', { mood: 'working', label: 'Reading', quiet: false })
    releaseWait('b', END)
    expect(moodsAcrossWindow()).toContain('done')
  })

  it("two claims on one wait: one released quiet silences the whole wait (outcome is the entry's)", () => {
    claimWait('a', { mood: 'working', label: 'Reading', quiet: false })
    claimWait('b', { mood: 'working', label: 'Reading', quiet: false })
    releaseWait('a', QUIET_END)
    expect(getSnapshot().mood).toBe('working') // b still holds it
    releaseWait('b', END)
    expect(moodsAcrossWindow()).not.toContain('done')
    expect(listFaceActivities()).toEqual([])
  })

  it('a quiet release never shows blocked, and quiet plus failed shows no done', () => {
    claimWait('a', { mood: 'working', label: 'Reading', quiet: false })
    releaseWait('a', QUIET_END)
    expect(moodsAcrossWindow()).not.toContain('blocked')
    resetFaceStore()
    claimWait('b', { mood: 'working', label: 'Reading', quiet: false })
    releaseWait('b', { done: true, failed: true, quiet: true })
    expect(moodsAcrossWindow()).not.toContain('done')
  })

  it('releasing an unknown claim, or the same claim twice, is a no-op', () => {
    claimWait('a', { mood: 'working', label: 'Reading', quiet: false })
    releaseWait('a', QUIET_END)
    expect(() => releaseWait('a', END)).not.toThrow()
    expect(() => releaseWait('nope', QUIET_END)).not.toThrow()
    expect(moodsAcrossWindow().every((m) => m === 'idle')).toBe(true)
  })
})
