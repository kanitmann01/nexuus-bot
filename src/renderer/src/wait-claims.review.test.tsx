// Independent review of slice C (#106): the claims the three wait sites hold must be stable and
// finite. A claim that re-claims every render is a bug even when the lighting tests pass, so this
// counts every notification the face store sends while a wait is lit and after it has ended, across
// forced re-renders and under StrictMode (useId must give the same claim id every time).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import type { BriefIpcResult, IpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'
import { DONE_DURATION_MS } from './face/moods'
import { getSnapshot, listFaceActivities, resetFaceStore, subscribe } from './face/store'
import { UpdatePanel } from './update-panel'
import { useIpcResult } from './use-ipc-result'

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

let errors: MockInstance<typeof console.error>
let notifications = 0
let unsubscribe: () => void

beforeEach(() => {
  vi.useFakeTimers()
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  resetFaceStore()
  notifications = 0
  unsubscribe = subscribe(() => {
    notifications += 1
  })
})
afterEach(() => {
  unsubscribe()
  const complaints = errors.mock.calls.map((call) => String(call[0]))
  errors.mockRestore()
  resetFaceStore()
  vi.useRealTimers()
  expect(complaints).toEqual([])
})

/** Lit and idle: forced re-renders and a long stretch of time must not touch the store again. */
const expectQuiet = (rerender: () => void) => {
  const before = notifications
  for (let i = 0; i < 5; i += 1) rerender()
  advance(10_000)
  expect(notifications).toBe(before)
}

function Probe({ call, label }: { call: () => Promise<IpcResult<string>>; label?: string }) {
  const state = useIpcResult(call, label ? { label } : undefined)
  return <p data-testid="s">{state.status}</p>
}

describe.each([
  ['plain', false],
  ['StrictMode', true],
])('claim stability (%s)', (_name, strict) => {
  const wrap = (node: React.ReactNode) => (strict ? <StrictMode>{node}</StrictMode> : node)

  it('useIpcResult: one stable claim while lit across re-renders, finite after the end', async () => {
    const pending = defer<IpcResult<string>>()
    const call = () => pending.promise
    const view = render(wrap(<Probe call={call} />))
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)
    expectQuiet(() => view.rerender(wrap(<Probe call={call} />)))
    expect(listFaceActivities()).toHaveLength(1)

    await settle(() => pending.resolve({ ok: true, data: 'x' }))
    advance(DONE_DURATION_MS + 100)
    expect(listFaceActivities()).toEqual([])
    expect(getSnapshot().mood).toBe('idle')
    expectQuiet(() => view.rerender(wrap(<Probe call={call} />)))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('useIpcResult: a failure ends and then stays ended (no re-claim after the quiet flip)', async () => {
    const pending = defer<IpcResult<string>>()
    const call = () => pending.promise
    const view = render(wrap(<Probe call={call} />))
    advance(150)
    await settle(() => pending.reject(new Error('down')))
    advance(DONE_DURATION_MS + 100)
    expect(screen.getByTestId('s')).toHaveTextContent('error')
    expect(listFaceActivities()).toEqual([])
    expectQuiet(() => view.rerender(wrap(<Probe call={call} />)))
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('DeskView: one claim while lit, finite after a quiet end', async () => {
    const pending = defer<BriefIpcResult>()
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: { getBrief: vi.fn(() => pending.promise) },
    })
    const view = render(wrap(<DeskView />))
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)
    expectQuiet(() => view.rerender(wrap(<DeskView />)))
    expect(listFaceActivities()).toHaveLength(1)

    await settle(() =>
      pending.resolve({
        ok: false,
        error: { code: 'INTERNAL', message: 'nope' },
      } as BriefIpcResult),
    )
    advance(DONE_DURATION_MS + 100)
    expect(listFaceActivities()).toEqual([])
    expectQuiet(() => view.rerender(wrap(<DeskView />)))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('UpdatePanel: one claim while lit, finite after a quiet end', async () => {
    const check = defer<IpcResult<unknown>>()
    const ok = (data: unknown) => Promise.resolve({ ok: true, data })
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: {
        getVersion: () => ok({ version: '1.2.3', platform: 'win32' }),
        getUpdateChannel: () => ok({ channel: 'alpha' }),
        getUpdateState: () => ok({ status: 'idle', version: null }),
        getUpdateFeed: () => ok({ configured: true, host: 'updates.example.com' }),
        checkForUpdate: () => check.promise,
      },
    })
    const node = <UpdatePanel dismissedUpdateVersion={null} onDismiss={() => {}} />
    const view = render(wrap(node))
    await settle(() => {})
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)
    expect(getSnapshot().label).toBe('Checking for updates')
    expectQuiet(() => view.rerender(wrap(node)))
    expect(listFaceActivities()).toHaveLength(1)

    await settle(() =>
      check.resolve({
        ok: false,
        error: { code: 'INTERNAL', message: 'nope' },
      } as IpcResult<unknown>),
    )
    advance(DONE_DURATION_MS + 100)
    expect(listFaceActivities()).toEqual([])
    expect(getSnapshot().mood).toBe('idle')
    expectQuiet(() => view.rerender(wrap(node)))
    expect(vi.getTimerCount()).toBe(0)
  })
})
