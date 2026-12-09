// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createCalendarTargets } from './calendar-targets.ts'
import { HarnessError } from './corpus.ts'

const targets = createCalendarTargets()
const context = { clock: 1_735_689_600, now: 1_735_689_600 }

const run = (target: string, input: unknown): unknown => {
  const runner = targets[target]
  if (runner === undefined) {
    throw new Error(`target ${target} is not registered`)
  }
  return runner(input, context)
}

describe('calendar corpus targets', () => {
  it('answers an empty store with an empty mapping', () => {
    expect(run('calendar.get-checks', { eventId: 'evt-empty' })).toEqual({})
  })

  it('keeps unicode ids and every digit of a large index', () => {
    expect(
      run('calendar.set-get-checks', {
        eventId: 'événement-日本語-👍',
        checks: [
          [9_007_199_254_740_993n, true],
          [Number.MAX_SAFE_INTEGER, false],
        ],
      }),
    ).toEqual({
      '9007199254740991': false,
      '9007199254740993': true,
    })
  })

  it('round-trips a unicode breakdown payload and replaces it', () => {
    expect(
      run('calendar.save-cached-breakdown', {
        cacheKey: 'evt-1',
        payloads: [{ subtasks: ['Prépare le budget', '日本語'] }, { subtasks: ['Résumé'] }],
      }),
    ).toEqual({ subtasks: ['Résumé'] })
  })

  it('clears only the calendar path', () => {
    expect(
      run('calendar.clear-path', {
        path: 'C:/Calendars/日本語.ics',
        otherKey: 'calendar_first_detected',
        otherValue: 'yes',
      }),
    ).toEqual({ path: null, other: 'yes' })
  })

  it('rejects malformed input as a harness error', () => {
    expect(() => run('calendar.get-checks', { eventId: 1 })).toThrow(HarnessError)
    expect(() => run('calendar.set-get-checks', { eventId: 'evt', checks: [[0, 'yes']] })).toThrow(
      HarnessError,
    )
  })
})
