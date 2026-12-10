// Tests for useIpcResult (slice C of #106). The hook had no tests before this slice.
//
// Part 1 pins the contract that does NOT change: loading -> success, the envelope error, a thrown
// bridge failure mapping to the INTERNAL bridge error, the stale-result guard after unmount, and a
// changed `call` identity re-running. These pass against today's code.
//
// Part 2 is the new contract (RED until C2 lands): every call registers one useFaceWait claim
// (100 ms gate, mood `working`, default label `Working`, caller label via `{ label }`), a success
// after the face lit flashes `done`, and a failed call ends quietly (D34/D43): no `done`, no
// `blocked`, the face back at idle with nothing left in the store or on the timer queue.
//
// The trap (spec C3): `quiet` flips to true in the same render in which `active` goes false, so the
// claim effect re-runs once before the gate state catches up. The failure tests therefore assert the
// END state (mood idle, store empty, no timers) at every step of the done window, not only "no done".
//
// Time is vitest fake timers; the face is read from the store directly (getSnapshot / useFaceState).
import { act, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import type { IpcResult } from '../../shared/ipc-contract'
import { DONE_DURATION_MS } from './face/moods'
import { getSnapshot, listFaceActivities, resetFaceStore } from './face/store'
import { type IpcCallState, useIpcResult } from './use-ipc-result'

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

const ok = <T,>(data: T): IpcResult<T> => ({ ok: true, data })
const fail = (code: 'INVALID_PAYLOAD' | 'INTERNAL', message: string): IpcResult<never> =>
  ({ ok: false, error: { code, message } }) as IpcResult<never>

type Call<T> = () => Promise<IpcResult<T>>

/** The smallest hook owner: renders the status (and data / error code) so tests can read it. */
function Probe<T extends string>({
  call,
  label,
  testId = 'probe',
}: {
  call: Call<T>
  label?: string
  testId?: string
}) {
  const state: IpcCallState<T> = useIpcResult(call, label === undefined ? undefined : { label })
  return (
    <p data-testid={testId} data-status={state.status}>
      {state.status === 'success' ? state.data : null}
      {state.status === 'error' ? `${state.error.code}|${state.error.message}` : null}
    </p>
  )
}

/** A caller that uses the unchanged one-argument form. */
function OneArgProbe({ call }: { call: Call<string> }) {
  const state = useIpcResult(call)
  return <p data-testid="one-arg" data-status={state.status} />
}

const status = (testId = 'probe') => screen.getByTestId(testId).getAttribute('data-status')
const mood = () => getSnapshot().mood
const label = () => getSnapshot().label
const advance = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}
/** Settles a deferred inside act and lets the hook's state update commit. */
const settle = async (action: () => void) => {
  await act(async () => {
    action()
  })
}

let errors: MockInstance<typeof console.error>

beforeEach(() => {
  vi.useFakeTimers()
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  resetFaceStore()
})

afterEach(() => {
  // Unmount first (cleanup also runs globally), then check nothing complained: a React `act`
  // warning or a setState-after-unmount complaint would surface here.
  const complaints = errors.mock.calls.map((call) => String(call[0]))
  errors.mockRestore()
  resetFaceStore()
  vi.useRealTimers()
  expect(complaints).toEqual([])
})

describe('useIpcResult: the unchanged contract (passes today)', () => {
  it('starts loading, then yields the data on an ok envelope', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} />)
    expect(status()).toBe('loading')

    await settle(() => pending.resolve(ok('hello')))
    expect(status()).toBe('success')
    expect(screen.getByTestId('probe')).toHaveTextContent('hello')
  })

  it('carries the typed envelope error through unchanged', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} />)

    await settle(() =>
      pending.resolve(fail('INVALID_PAYLOAD', 'The request payload is not valid.')),
    )
    expect(status()).toBe('error')
    expect(screen.getByTestId('probe')).toHaveTextContent(
      'INVALID_PAYLOAD|The request payload is not valid.',
    )
  })

  it('maps a thrown bridge failure to the INTERNAL bridge error, hiding the thrown message', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} />)

    await settle(() => pending.reject(new Error('secret detail from the bridge')))
    expect(status()).toBe('error')
    expect(screen.getByTestId('probe')).toHaveTextContent(
      'INTERNAL|The main process did not respond.',
    )
    expect(screen.getByTestId('probe')).not.toHaveTextContent('secret detail')
  })

  it('maps a synchronously throwing call to the same bridge error', async () => {
    const throwing: Call<string> = () => {
      throw new Error('bridge missing')
    }
    render(<Probe call={throwing} />)
    await settle(() => {})
    expect(status()).toBe('error')
    expect(screen.getByTestId('probe')).toHaveTextContent(
      'INTERNAL|The main process did not respond.',
    )
  })

  it('ignores a result that arrives after unmount (no state update, no complaint)', async () => {
    const pending = defer<IpcResult<string>>()
    const { unmount } = render(<Probe call={() => pending.promise} />)
    unmount()
    await settle(() => pending.resolve(ok('too late')))
    // The afterEach turns any React warning into a failure; there is nothing to read here.
    expect(screen.queryByTestId('probe')).toBeNull()
  })

  it('ignores a rejection that arrives after unmount', async () => {
    const pending = defer<IpcResult<string>>()
    const { unmount } = render(<Probe call={() => pending.promise} />)
    unmount()
    await settle(() => pending.reject(new Error('too late')))
    expect(screen.queryByTestId('probe')).toBeNull()
  })

  it('calls once per identity and re-runs when the call identity changes', async () => {
    const first = vi.fn(() => Promise.resolve(ok('first')))
    const second = vi.fn(() => Promise.resolve(ok('second')))
    const { rerender } = render(<Probe call={first} />)
    await settle(() => {})
    expect(screen.getByTestId('probe')).toHaveTextContent('first')
    expect(first).toHaveBeenCalledTimes(1)

    // Same identity: no new request.
    rerender(<Probe call={first} />)
    await settle(() => {})
    expect(first).toHaveBeenCalledTimes(1)

    rerender(<Probe call={second} />)
    await settle(() => {})
    expect(second).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('probe')).toHaveTextContent('second')
  })

  it('drops the superseded request when the identity changes while it is in flight', async () => {
    const slow = defer<IpcResult<string>>()
    const fast = defer<IpcResult<string>>()
    const { rerender } = render(<Probe call={() => slow.promise} />)
    rerender(<Probe call={() => fast.promise} />)
    // A new inline arrow is a new identity on every render; resolve the latest, then the stale one.
    await settle(() => fast.resolve(ok('fast')))
    await settle(() => slow.resolve(ok('slow')))
    expect(screen.getByTestId('probe')).toHaveTextContent('fast')
  })

  it('returns to loading when the call identity changes, so no stale result shows', async () => {
    const first = defer<IpcResult<string>>()
    const second = defer<IpcResult<string>>()
    const { rerender } = render(<Probe call={() => first.promise} />)
    await settle(() => first.resolve(ok('first')))
    expect(status()).toBe('success')

    rerender(<Probe call={() => second.promise} />)
    expect(status()).toBe('loading')
    expect(screen.getByTestId('probe')).not.toHaveTextContent('first')

    await settle(() => second.resolve(ok('second')))
    expect(status()).toBe('success')
    expect(screen.getByTestId('probe')).toHaveTextContent('second')
  })

  it('still accepts the one-argument form', async () => {
    const call = vi.fn(() => Promise.resolve(ok('x')))
    render(<OneArgProbe call={call} />)
    await settle(() => {})
    expect(status('one-arg')).toBe('success')
  })
})

describe('useIpcResult: lighting the face (RED until C2)', () => {
  it('lights the face with the default label "Working" once the call outlasts 100 ms', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} />)
    expect(mood()).toBe('idle')

    advance(99)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)

    advance(1)
    expect(mood()).toBe('working')
    expect(label()).toBe('Working')

    await settle(() => pending.resolve(ok('done')))
  })

  it('uses the caller label from { label }', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} label="Reading your inbox" />)
    advance(100)
    expect(mood()).toBe('working')
    expect(label()).toBe('Reading your inbox')

    await settle(() => pending.resolve(ok('x')))
  })

  it('never lights the face for a call that settles before 100 ms, and never flashes done', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} />)
    advance(60)
    await settle(() => pending.resolve(ok('quick')))
    expect(status()).toBe('success')

    for (const ms of [0, 1, 39, 1, DONE_DURATION_MS]) {
      advance(ms)
      expect(mood()).toBe('idle')
    }
    expect(listFaceActivities()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a quick failure inside the gate is silent too', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} />)
    advance(30)
    await settle(() => pending.resolve(fail('INTERNAL', 'nope')))
    expect(status()).toBe('error')
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('after a lit success flashes done for DONE_DURATION_MS, then returns to idle', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} />)
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => pending.resolve(ok('finished')))
    expect(status()).toBe('success')
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS - 50)
    expect(mood()).toBe('done')
    advance(60)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an envelope error after lighting ends quietly: no done, no blocked, idle, nothing left', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} />)
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => pending.resolve(fail('INVALID_PAYLOAD', 'bad request')))
    expect(status()).toBe('error')

    // Checked at every step: a done flash would come and go inside this window.
    const seen: string[] = []
    for (const ms of [0, 1, 10, 50, 500, DONE_DURATION_MS - 561, 100, DONE_DURATION_MS]) {
      advance(ms)
      seen.push(mood())
    }
    expect(seen.filter((m) => m !== 'idle')).toEqual([])
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a thrown bridge rejection after lighting ends quietly too', async () => {
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} />)
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => pending.reject(new Error('bridge down')))
    expect(status()).toBe('error')

    const seen: string[] = []
    for (const ms of [0, 1, 10, 50, 500, DONE_DURATION_MS - 561, 100, DONE_DURATION_MS]) {
      advance(ms)
      seen.push(mood())
    }
    expect(seen.filter((m) => m !== 'idle')).toEqual([])
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the quiet flip: the render that sets active=false also sets quiet=true, and the face still ends idle', async () => {
    // Same scenario as above, but watching the store on the very commit of the failure: the face
    // must not be `blocked` (D34) and no done may be scheduled. Fails if the flip makes the claim
    // effect release as a normal end and re-claim.
    const pending = defer<IpcResult<string>>()
    render(<Probe call={() => pending.promise} label="Reading your inbox" />)
    advance(150)
    expect(label()).toBe('Reading your inbox')

    await settle(() => pending.reject(new Error('boom')))
    expect(mood()).not.toBe('blocked')
    expect(mood()).not.toBe('done')
    // Any done is armed by a 0 ms timer inside the store; run it and look again.
    advance(0)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
  })

  it('releases two concurrent hooks independently', async () => {
    const a = defer<IpcResult<string>>()
    const b = defer<IpcResult<string>>()
    render(
      <>
        <Probe call={() => a.promise} label="Reading A" testId="a" />
        <Probe call={() => b.promise} label="Reading B" testId="b" />
      </>,
    )
    advance(150)
    expect(
      listFaceActivities()
        .map((entry) => entry.label)
        .sort(),
    ).toEqual(['Reading A', 'Reading B'])

    // A fails (quiet): B keeps the face busy with its own label.
    await settle(() => a.reject(new Error('A down')))
    advance(DONE_DURATION_MS + 100)
    expect(status('a')).toBe('error')
    expect(mood()).toBe('working')
    expect(listFaceActivities().map((entry) => entry.label)).toEqual(['Reading B'])

    // B succeeds: its own done, then idle.
    await settle(() => b.resolve(ok('B ok')))
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS + 10)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a hook that settles inside its gate does not disturb a sibling that is already lit', async () => {
    const slow = defer<IpcResult<string>>()
    const quick = defer<IpcResult<string>>()
    const { rerender } = render(<Probe call={() => slow.promise} label="Slow" testId="slow" />)
    advance(100)
    expect(mood()).toBe('working')

    rerender(
      <>
        <Probe call={() => slow.promise} label="Slow" testId="slow" />
        <Probe call={() => quick.promise} label="Quick" testId="quick" />
      </>,
    )
    advance(20)
    await settle(() => quick.resolve(ok('q')))
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('working')
    expect(listFaceActivities().map((entry) => entry.label)).toEqual(['Slow'])

    await settle(() => slow.resolve(ok('s')))
  })

  it('withdraws the claim on unmount mid-wait without a done', async () => {
    const pending = defer<IpcResult<string>>()
    const { unmount } = render(<Probe call={() => pending.promise} />)
    advance(150)
    expect(mood()).toBe('working')

    unmount()
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    for (const ms of [0, 1, 50, DONE_DURATION_MS]) {
      advance(ms)
      expect(mood()).toBe('idle')
    }
    await settle(() => pending.resolve(ok('after unmount')))
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a changed call identity mid-wait keeps one claim and the new request lights as before', async () => {
    const first = defer<IpcResult<string>>()
    const second = defer<IpcResult<string>>()
    const { rerender } = render(<Probe call={() => first.promise} />)
    advance(150)
    expect(mood()).toBe('working')

    rerender(<Probe call={() => second.promise} />)
    // The state stays "loading" for the new call: the face stays lit with one entry.
    expect(listFaceActivities()).toHaveLength(1)

    await settle(() => second.resolve(ok('second')))
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS + 10)
    expect(mood()).toBe('idle')
  })
})

describe('useIpcResult: React StrictMode', () => {
  it('leaves no stray claim after the double effects: one entry while lit, none after a quiet end', async () => {
    const pending = defer<IpcResult<string>>()
    // A stable call so StrictMode's double effect re-runs the same request twice, as in main.tsx.
    const call: Call<string> = () => pending.promise
    render(
      <StrictMode>
        <Probe call={call} label="Strict read" />
      </StrictMode>,
    )
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)
    expect(mood()).toBe('working')
    expect(label()).toBe('Strict read')

    await settle(() => pending.reject(new Error('down')))
    advance(DONE_DURATION_MS + 100)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('under StrictMode a lit success is exactly one done, then idle', async () => {
    const pending = defer<IpcResult<string>>()
    const call: Call<string> = () => pending.promise
    render(
      <StrictMode>
        <Probe call={call} />
      </StrictMode>,
    )
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)

    await settle(() => pending.resolve(ok('ok')))
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS + 10)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('under StrictMode an unmount while lit leaves no claim and no done', () => {
    const call: Call<string> = () => new Promise(() => {})
    const { unmount } = render(
      <StrictMode>
        <Probe call={call} />
      </StrictMode>,
    )
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)
    unmount()
    expect(listFaceActivities()).toEqual([])
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
  })
})
