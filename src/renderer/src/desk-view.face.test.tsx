// Face lighting at the opening brief (slice C of #106, spec C2/C3). DeskView keeps its own `loading`
// state and calls `window.desk.getBrief()` directly, so it is one of the three places a wait lives.
//
// Contract: a brief load that outlasts 100 ms lights the face (mood `working`, label
// `Reading your desk`), one that settles sooner never does, a lit success flashes `done` then idle,
// and a failed load (envelope error or thrown bridge failure) ends QUIETLY - no `done`, no `blocked`,
// idle, nothing left in the store or on the timer queue (D34/D43). Retry starts a fresh wait that
// lights again. Leaving the desk mid-wait withdraws the claim without a done.
//
// All of this is RED until C2 lands. The existing desk-view tests are untouched.
// Time is vitest fake timers; `window.desk.getBrief` is a deferred promise per attempt.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'
import FaceSlot from './face/FaceSlot'
import { DONE_DURATION_MS } from './face/moods'
import { getSnapshot, listFaceActivities, resetFaceStore } from './face/store'
import { notifyInboxChanged } from './inbox-refresh'

const LABEL = 'Reading your desk'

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

const BRIEF: BriefIpcResult = {
  ok: true,
  data: {
    generatedAt: 1_772_611_200_000,
    workbook: { status: 'no-baseline' },
    inbox: { unreadCount: 0, items: [] },
  },
}
const BRIEF_ERROR: BriefIpcResult = {
  ok: false,
  error: { code: 'INTERNAL', message: 'The brief could not be built.' },
}

const getBrief = vi.fn<() => Promise<BriefIpcResult>>()

const mood = () => getSnapshot().mood
const label = () => getSnapshot().label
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
/** Every mood the face shows across the done window; anything but idle is a leak. */
const moodsAcross = (steps: readonly number[]): string[] => {
  const seen: string[] = []
  for (const ms of steps) {
    advance(ms)
    seen.push(mood())
  }
  return seen
}
const WINDOW = [0, 1, 10, 50, 500, DONE_DURATION_MS - 561, 100, DONE_DURATION_MS]

let errors: MockInstance<typeof console.error>

beforeEach(() => {
  vi.useFakeTimers()
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  resetFaceStore()
  getBrief.mockReset()
  Object.defineProperty(window, 'desk', { configurable: true, value: { getBrief } })
})

afterEach(() => {
  const complaints = errors.mock.calls.map((call) => String(call[0]))
  errors.mockRestore()
  resetFaceStore()
  vi.useRealTimers()
  expect(complaints).toEqual([])
})

describe('DeskView lights the face while the brief loads', () => {
  it('lights working with "Reading your desk" once the load outlasts 100 ms, not before', async () => {
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(pending.promise)
    render(<DeskView />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(mood()).toBe('idle')

    advance(99)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)

    advance(1)
    expect(mood()).toBe('working')
    expect(label()).toBe(LABEL)

    await settle(() => pending.resolve(BRIEF))
  })

  it('shows the label on the real rail face tooltip next to the desk', async () => {
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(pending.promise)
    const { container } = render(
      <>
        <FaceSlot slot="rail" />
        <DeskView />
      </>,
    )
    advance(150)
    const face = container.querySelector('[data-face-slot="rail"] .face-box')
    expect(face).toHaveAttribute('data-mood', 'working')
    expect(face).toHaveAttribute('title', `Nexuus Bot: ${LABEL}`)

    await settle(() => pending.resolve(BRIEF))
  })

  it('never lights for a brief that arrives inside the gate, and never flashes done', async () => {
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(pending.promise)
    render(<DeskView />)
    advance(60)
    await settle(() => pending.resolve(BRIEF))
    expect(screen.getByRole('region', { name: 'Opening brief' })).toHaveAttribute(
      'data-brief-state',
      'no-baseline',
    )
    expect(moodsAcross([0, 1, 39, DONE_DURATION_MS]).filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('flashes done for DONE_DURATION_MS after a lit success, then returns to idle', async () => {
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(pending.promise)
    render(<DeskView />)
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => pending.resolve(BRIEF))
    expect(screen.getByRole('region', { name: 'Opening brief' })).toHaveAttribute(
      'data-brief-state',
      'no-baseline',
    )
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS - 50)
    expect(mood()).toBe('done')
    advance(60)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('DeskView: a failed brief ends quietly (D34/D43)', () => {
  it('an envelope error after lighting: no done, no blocked, idle, nothing left', async () => {
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(pending.promise)
    render(<DeskView />)
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => pending.resolve(BRIEF_ERROR))
    // spec-37: fixed error copy replaces error.message.
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The opening brief could not be loaded. Please try again.',
    )
    expect(mood()).not.toBe('blocked')
    expect(moodsAcross(WINDOW).filter((m) => m !== 'idle')).toEqual([])
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a thrown bridge failure after lighting ends quietly too', async () => {
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(pending.promise)
    render(<DeskView />)
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => pending.reject(new Error('bridge down')))
    // spec-37: fixed error copy replaces error.message.
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The opening brief could not be loaded. Please try again.',
    )
    expect(moodsAcross(WINDOW).filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a failure inside the gate is silent as well', async () => {
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(pending.promise)
    render(<DeskView />)
    advance(40)
    await settle(() => pending.resolve(BRIEF_ERROR))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(moodsAcross([0, 100, DONE_DURATION_MS]).filter((m) => m !== 'idle')).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('DeskView: health at rest (#113)', () => {
  const BROKEN: BriefIpcResult = {
    ok: true,
    data: {
      generatedAt: 1_772_611_200_000,
      workbook: { status: 'invalid', expectedPath: 'C:/desk/workbook.csv' },
      inbox: { unreadCount: 0, items: [] },
    },
  }

  it('shows blocked at rest for a broken desk and clears it when a later read recovers', async () => {
    const first = defer<BriefIpcResult>()
    const second = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render(
      <>
        <FaceSlot slot="rail" />
        <DeskView />
      </>,
    )

    await settle(() => first.resolve(BROKEN))
    advance(0)
    advance(DONE_DURATION_MS)
    expect(screen.getByRole('region', { name: 'Opening brief' })).toHaveAttribute(
      'data-desk-health',
      'blocked',
    )
    expect(mood()).toBe('blocked')
    expect(label()).toBe('Workbook unavailable')

    // The desk re-reads itself on a signal; no click, no focus, no user action.
    await settle(() => notifyInboxChanged())
    await settle(() => second.resolve(BRIEF))

    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
  })

  it('goes from idle to blocked when a later read finds the desk broken', async () => {
    const first = defer<BriefIpcResult>()
    const second = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render(<DeskView />)

    await settle(() => first.resolve(BRIEF))
    advance(0)
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('idle')

    await settle(() => notifyInboxChanged())
    await settle(() => second.resolve(BROKEN))

    expect(mood()).toBe('blocked')
    expect(label()).toBe('Workbook unavailable')
  })
})

describe('DeskView: Retry re-lights', () => {
  it('Retry after an error starts a fresh gate and lights again, then done on success', async () => {
    const first = defer<BriefIpcResult>()
    const second = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render(<DeskView />)
    advance(150)
    await settle(() => first.resolve(BRIEF_ERROR))
    advance(DONE_DURATION_MS + 100)
    expect(mood()).toBe('idle')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(getBrief).toHaveBeenCalledTimes(2)
    // A fresh no-flicker gate: nothing yet, then lit with the same label.
    expect(mood()).toBe('idle')
    advance(99)
    expect(mood()).toBe('idle')
    advance(1)
    expect(mood()).toBe('working')
    expect(label()).toBe(LABEL)
    expect(listFaceActivities()).toHaveLength(1)

    await settle(() => second.resolve(BRIEF))
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS + 10)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a second failure after Retry ends quietly again', async () => {
    const first = defer<BriefIpcResult>()
    const second = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render(<DeskView />)
    advance(150)
    await settle(() => first.reject(new Error('down')))
    advance(DONE_DURATION_MS + 100)

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    advance(150)
    expect(mood()).toBe('working')
    await settle(() => second.reject(new Error('still down')))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(moodsAcross(WINDOW).filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('Retry that settles inside its own gate never lights', async () => {
    const first = defer<BriefIpcResult>()
    const second = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render(<DeskView />)
    await settle(() => first.resolve(BRIEF_ERROR))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    advance(30)
    await settle(() => second.resolve(BRIEF))
    expect(moodsAcross([0, 100, DONE_DURATION_MS]).filter((m) => m !== 'idle')).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('DeskView: leaving mid-wait', () => {
  it('unmounting while lit withdraws the claim with no done and no stray timers', async () => {
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(pending.promise)
    const { unmount } = render(<DeskView />)
    advance(150)
    expect(mood()).toBe('working')

    unmount()
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(moodsAcross([0, 1, 50, DONE_DURATION_MS]).filter((m) => m !== 'idle')).toEqual([])

    // The result arriving later changes nothing.
    await settle(() => pending.resolve(BRIEF))
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('unmounting inside the gate leaves no timer', () => {
    getBrief.mockReturnValueOnce(new Promise(() => {}))
    const { unmount } = render(<DeskView />)
    advance(40)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    advance(1000)
    expect(mood()).toBe('idle')
  })

  it('under StrictMode one load is one claim and a quiet end leaves nothing', async () => {
    const pending = defer<BriefIpcResult>()
    // StrictMode runs the effect twice, so two requests go out; both resolve to the same deferred.
    getBrief.mockReturnValue(pending.promise)
    render(
      <StrictMode>
        <DeskView />
      </StrictMode>,
    )
    advance(150)
    expect(listFaceActivities()).toHaveLength(1)
    expect(label()).toBe(LABEL)

    await settle(() => pending.resolve(BRIEF_ERROR))
    expect(moodsAcross(WINDOW).filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
