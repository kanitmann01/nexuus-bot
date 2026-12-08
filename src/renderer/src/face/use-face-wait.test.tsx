// Focused tests for useFaceWait (slice B2 of #106), against small local components only: the target
// has no Button/useBusy, and the source's face-wait tests lean on them. They pin the wait contract the
// port must keep: the no-flicker gate, `failed` holding blocked, `quiet` ending silently, unmount
// withdrawing without a done, and several claims on the face store not clobbering each other.
//
// Time is vitest fake timers; the store is read directly (getSnapshot / listFaceActivities), so no
// FaceSlot and no matchMedia are involved. Every test also fails on any console.error, which is how
// a React `act` warning or an update-after-unmount complaint would surface.
import { act, render } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { DONE_DURATION_MS } from './moods'
import { getSnapshot, listFaceActivities, resetFaceStore } from './store'
import { type UseFaceWaitArgs, useFaceWait } from './useFaceWait'

interface WaiterProps extends UseFaceWaitArgs {
  claimId?: string
}

/** The smallest possible wait owner: one claim id, the hook's args as props, no markup. */
function Waiter({ claimId = 'w1', ...args }: WaiterProps) {
  useFaceWait(claimId, args)
  return null
}

const mood = () => getSnapshot().mood
const label = () => getSnapshot().label
const advance = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

let errors: MockInstance<typeof console.error>

beforeEach(() => {
  vi.useFakeTimers()
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  resetFaceStore()
})

afterEach(() => {
  // Unmount first, then check nothing complained while it all happened.
  const complaints = errors.mock.calls.map((call) => String(call[0]))
  errors.mockRestore()
  resetFaceStore()
  vi.useRealTimers()
  expect(complaints).toEqual([])
})

describe('useFaceWait: the 100 ms gate', () => {
  it('registers no mood before 100 ms and working after, with the label as the tooltip text', () => {
    render(<Waiter active label="Saving your note" />)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)

    advance(99)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)

    advance(1)
    expect(mood()).toBe('working')
    expect(label()).toBe('Saving your note')
  })

  it('never lights the face for a wait that ends inside the gate, and never fires a done', () => {
    const { rerender } = render(<Waiter active />)
    advance(60)
    rerender(<Waiter active={false} />)
    advance(DONE_DURATION_MS + 500)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)
    // The gate timer was cleared rather than left to fire: nothing is pending at all.
    expect(vi.getTimerCount()).toBe(0)
  })

  it('honours a caller-supplied delay', () => {
    render(<Waiter active delayMs={250} />)
    advance(249)
    expect(mood()).toBe('idle')
    advance(1)
    expect(mood()).toBe('working')
  })

  it('registers on the next render with delayMs=0', () => {
    render(<Waiter active delayMs={0} />)
    expect(mood()).toBe('working')
  })

  it('does not arm the gate while inactive, and starts a fresh gate when it turns active', () => {
    const { rerender } = render(<Waiter active={false} />)
    advance(500)
    expect(mood()).toBe('idle')
    rerender(<Waiter active />)
    advance(99)
    expect(mood()).toBe('idle')
    advance(1)
    expect(mood()).toBe('working')
  })

  it('names the mood the caller asks for (thinking, reading), working by default', () => {
    const { rerender } = render(<Waiter active mood="thinking" delayMs={0} />)
    expect(mood()).toBe('thinking')
    rerender(<Waiter active mood="reading" delayMs={0} />)
    expect(mood()).toBe('reading')
    rerender(<Waiter active delayMs={0} />)
    expect(mood()).toBe('working')
  })
})

describe('useFaceWait: a normal end versus quiet', () => {
  it('flashes done for the configured hold when a wait ends while still mounted (control)', () => {
    const { rerender } = render(<Waiter active label="Exporting" />)
    advance(100)
    expect(mood()).toBe('working')

    rerender(<Waiter active={false} label="Exporting" />)
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS - 50)
    expect(mood()).toBe('done')
    advance(60)
    expect(mood()).toBe('idle')
  })

  it('ends a quiet wait without a done flash', () => {
    const { rerender } = render(<Waiter active quiet label="Refreshing" />)
    advance(100)
    expect(mood()).toBe('working')

    rerender(<Waiter active={false} quiet label="Refreshing" />)
    expect(mood()).toBe('idle')
    for (const ms of [0, 1, 50, DONE_DURATION_MS]) {
      advance(ms)
      expect(mood()).toBe('idle')
    }
    expect(listFaceActivities()).toHaveLength(0)
  })
})

describe('useFaceWait: failed holds blocked until cleared', () => {
  it('shows blocked with the failure text at once, without waiting for the gate', () => {
    render(<Waiter active={false} failed="Could not save" />)
    expect(mood()).toBe('blocked')
    expect(label()).toBe('Could not save')
  })

  it('falls back to the wait label when failed is plain true', () => {
    render(<Waiter active={false} failed label="Sync" />)
    expect(mood()).toBe('blocked')
    expect(label()).toBe('Sync')
  })

  it('holds blocked, with no done, after the wait that failed ends, and survives re-renders', () => {
    const { rerender } = render(<Waiter active label="Saving" />)
    advance(100)
    expect(mood()).toBe('working')

    rerender(<Waiter active={false} failed="Save failed" label="Saving" />)
    for (const ms of [0, 10, DONE_DURATION_MS]) {
      advance(ms)
      expect(mood()).toBe('blocked')
      expect(label()).toBe('Save failed')
    }

    // Unrelated re-renders (new object identities, same values) do not drop it.
    rerender(<Waiter active={false} failed="Save failed" label="Saving" />)
    rerender(<Waiter active={false} failed="Save failed" label="Saving" />)
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('blocked')
    expect(label()).toBe('Save failed')
  })

  it('clears blocked when the component clears the failure', () => {
    const { rerender } = render(<Waiter active={false} failed="Save failed" />)
    expect(mood()).toBe('blocked')
    rerender(<Waiter active={false} failed={false} />)
    expect(mood()).toBe('idle')
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('idle')
  })

  it('keeps its failure claim apart from the wait claim of the same component', () => {
    const { rerender } = render(<Waiter active label="Saving" failed="Save failed" />)
    advance(100)
    // A running request outranks a blocked at rest while it runs ...
    expect(mood()).toBe('working')
    // ... and the failure is what is left when the request stops.
    rerender(<Waiter active={false} label="Saving" failed="Save failed" />)
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('blocked')
  })
})

describe('useFaceWait: withdraw on unmount', () => {
  it('stops the gate timer when unmounted before the gate opens, with no update afterwards', () => {
    const { unmount } = render(<Waiter active />)
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    advance(1000)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)
  })

  it('withdraws an open claim on unmount without firing a done', () => {
    const { unmount } = render(<Waiter active label="Importing" />)
    advance(100)
    expect(mood()).toBe('working')

    unmount()
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)
    // Checked at every step, not just the end: a done flash would come and go inside this window.
    for (const ms of [0, 1, 50, DONE_DURATION_MS - 51, 100]) {
      advance(ms)
      expect(mood()).toBe('idle')
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('withdraws a failure claim on unmount', () => {
    const { unmount } = render(<Waiter active={false} failed="Boom" />)
    expect(mood()).toBe('blocked')
    unmount()
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)
  })
})

describe('useFaceWait: overlapping claims', () => {
  it('keeps the earlier claim when a later one settles first', () => {
    const { rerender } = render(
      <>
        <Waiter claimId="early" active label="Loading projects" />
        <Waiter claimId="late" active={false} label="Loading tasks" />
      </>,
    )
    advance(40)
    rerender(
      <>
        <Waiter claimId="early" active label="Loading projects" />
        <Waiter claimId="late" active label="Loading tasks" />
      </>,
    )
    advance(100)
    // Both past their gates: two waits, two activities.
    expect(listFaceActivities().map((a) => a.label)).toEqual(
      expect.arrayContaining(['Loading projects', 'Loading tasks']),
    )
    expect(listFaceActivities()).toHaveLength(2)

    // The later wait settles while the earlier one still runs.
    rerender(
      <>
        <Waiter claimId="early" active label="Loading projects" />
        <Waiter claimId="late" active={false} label="Loading tasks" />
      </>,
    )
    expect(listFaceActivities().map((a) => a.label)).toEqual(['Loading projects'])

    advance(DONE_DURATION_MS + 100)
    expect(mood()).toBe('working')
    expect(label()).toBe('Loading projects')
    expect(listFaceActivities().map((a) => a.label)).toEqual(['Loading projects'])
  })

  it('does not clear a shared wait while another claim on the same wait is still active', () => {
    // Two primitives carrying one wait (same label, ellipsis ignored) hold one activity.
    const both = (a: boolean, b: boolean) => (
      <>
        <Waiter claimId="phase" active={a} label="Saving" />
        <Waiter claimId="button" active={b} label="Saving..." />
      </>
    )
    const { rerender } = render(both(true, true))
    advance(100)
    expect(listFaceActivities()).toHaveLength(1)
    expect(mood()).toBe('working')

    rerender(both(false, true))
    advance(DONE_DURATION_MS)
    expect(listFaceActivities()).toHaveLength(1)
    expect(mood()).toBe('working')

    rerender(both(false, false))
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS + 10)
    expect(mood()).toBe('idle')
  })
})

describe('useFaceWait: React StrictMode', () => {
  it('does not double-claim a wait across the double mount and double effects', () => {
    const { unmount } = render(
      <StrictMode>
        <Waiter active label="Strict wait" />
      </StrictMode>,
    )
    advance(100)
    expect(listFaceActivities()).toHaveLength(1)
    expect(mood()).toBe('working')

    unmount()
    expect(listFaceActivities()).toHaveLength(0)
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('idle')
  })

  it('does not double-claim with delayMs=0 either, and a single release ends it', () => {
    const { rerender, unmount } = render(
      <StrictMode>
        <Waiter active delayMs={0} label="Strict now" />
      </StrictMode>,
    )
    expect(listFaceActivities()).toHaveLength(1)
    rerender(
      <StrictMode>
        <Waiter active={false} delayMs={0} label="Strict now" />
      </StrictMode>,
    )
    advance(0)
    // One real end gives exactly one done, then the face is clear.
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS + 10)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)
    unmount()
  })

  it('does not double the failure claim', () => {
    const { rerender } = render(
      <StrictMode>
        <Waiter active={false} failed="Strict fail" />
      </StrictMode>,
    )
    expect(listFaceActivities()).toHaveLength(1)
    rerender(
      <StrictMode>
        <Waiter active={false} failed={false} />
      </StrictMode>,
    )
    expect(listFaceActivities()).toHaveLength(0)
    expect(mood()).toBe('idle')
  })
})
