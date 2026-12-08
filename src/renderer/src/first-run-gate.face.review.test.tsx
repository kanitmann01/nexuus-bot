// Independent review of spec C4b (#106 slice C): FirstRunGate's `secret:has` goes through
// useIpcResult, so a slow key check registers a face claim while no rail is mounted. The spec calls
// that accepted and untested; these tests prove the claim is released on success and on failure,
// leaves no timer or activity behind, and that the Arrival and error screens render no face.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import type { IpcResult } from '../../shared/ipc-contract'
import { FirstRunGate } from './arrival-gate'
import { DONE_DURATION_MS } from './face/moods'
import { getSnapshot, listFaceActivities, resetFaceStore } from './face/store'

type Has = IpcResult<{ name: string; exists: boolean }>
interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}
const defer = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
const advance = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}
const settle = async (action: () => void) => {
  await act(async () => {
    action()
  })
}
const NO_KEY: Has = { ok: true, data: { name: AI_KEY_SECRET_NAME, exists: false } }
const HAS_ERROR = {
  ok: false,
  error: { code: 'INTERNAL', message: 'The key check failed.' },
} as unknown as Has
const noFace = () => {
  expect(document.querySelector('[data-face-slot]')).toBeNull()
  expect(document.querySelector('.face-box')).toBeNull()
}

const hasSecret = vi.fn<() => Promise<Has>>()
let errors: MockInstance<typeof console.error>

beforeEach(() => {
  vi.useFakeTimers()
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  resetFaceStore()
  hasSecret.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      hasSecret,
      setSecret: vi.fn(),
      getDataSource: vi.fn(async () => ({
        ok: true,
        data: { path: 'C:/nexuus-data', isDefault: true },
      })),
      setDataSource: vi.fn(),
      pickDataSource: vi.fn(),
    },
  })
})
afterEach(() => {
  const complaints = errors.mock.calls.map((call) => String(call[0]))
  errors.mockRestore()
  resetFaceStore()
  vi.useRealTimers()
  expect(complaints).toEqual([])
})

const renderGate = (strict = false) => {
  const gate = (
    <FirstRunGate>
      <p>Desk shell</p>
    </FirstRunGate>
  )
  return render(strict ? <StrictMode>{gate}</StrictMode> : gate)
}

describe.each([
  ['plain', false],
  ['StrictMode', true],
])('FirstRunGate claim (%s)', (_name, strict) => {
  it('a slow key check claims in the store with no face on screen, and a success releases it', async () => {
    const pending = defer<Has>()
    hasSecret.mockImplementation(() => pending.promise)
    renderGate(strict)
    expect(screen.getByRole('status')).toHaveTextContent('Opening your desk')

    advance(99)
    expect(listFaceActivities()).toHaveLength(0)
    advance(1)
    expect(listFaceActivities()).toHaveLength(1)
    expect(getSnapshot().label).toBe('Working')
    noFace()

    await settle(() => pending.resolve(NO_KEY))
    await settle(() => {})
    expect(screen.getByRole('heading', { level: 1, name: 'Arrival' })).toBeInTheDocument()
    noFace()
    expect(listFaceActivities()).toEqual([])

    // The success may flash done in the store (nothing renders it here); it must expire.
    advance(DONE_DURATION_MS + 100)
    expect(getSnapshot().mood).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    noFace()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a slow failing key check is released quietly: no done, no blocked, nothing left', async () => {
    const pending = defer<Has>()
    hasSecret.mockImplementation(() => pending.promise)
    renderGate(strict)
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)
    noFace()

    await settle(() => pending.resolve(HAS_ERROR))
    expect(screen.getByRole('alert')).toHaveTextContent('The key check failed.')
    noFace()
    const seen: string[] = []
    for (const ms of [0, 1, 10, 100, 800, DONE_DURATION_MS]) {
      advance(ms)
      seen.push(getSnapshot().mood)
    }
    expect(seen.filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a thrown bridge failure is released quietly too, and a Try again leaves nothing behind', async () => {
    const first = defer<Has>()
    const second = defer<Has>()
    let current = first
    hasSecret.mockImplementation(() => current.promise)
    renderGate(strict)
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)

    await settle(() => first.reject(new Error('bridge down')))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    advance(DONE_DURATION_MS + 100)
    expect(listFaceActivities()).toEqual([])
    expect(getSnapshot().mood).toBe('idle')

    current = second
    await settle(() => fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
    // useIpcResult keeps the error state while a retry runs (existing behaviour), so the retry
    // does not light the face; whatever it does, it must leave nothing behind.
    advance(150)
    noFace()
    await settle(() => second.reject(new Error('still down')))
    const seen: string[] = []
    for (const ms of [0, 1, 10, 100, 800, DONE_DURATION_MS]) {
      advance(ms)
      seen.push(getSnapshot().mood)
    }
    expect(seen.filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a key check that settles inside the gate never claims at all', async () => {
    const pending = defer<Has>()
    hasSecret.mockImplementation(() => pending.promise)
    renderGate(strict)
    advance(60)
    await settle(() => pending.resolve(NO_KEY))
    await settle(() => {})
    expect(screen.getByRole('heading', { level: 1, name: 'Arrival' })).toBeInTheDocument()
    advance(DONE_DURATION_MS)
    expect(listFaceActivities()).toEqual([])
    expect(getSnapshot().mood).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('unmounting during the slow check withdraws the claim with no done', async () => {
    const pending = defer<Has>()
    hasSecret.mockImplementation(() => pending.promise)
    const view = renderGate(strict)
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)
    view.unmount()
    expect(listFaceActivities()).toEqual([])
    advance(DONE_DURATION_MS)
    expect(getSnapshot().mood).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
    await settle(() => pending.resolve(NO_KEY))
  })
})
