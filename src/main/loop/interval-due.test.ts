// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { intervalDue, latchEpochMs } from './interval-due'

const NOW = Date.parse('2026-06-01T12:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()

describe('intervalDue', () => {
  it('fires and seeds now on first sighting', () => {
    expect(intervalDue(null, 60, NOW)).toEqual({ due: true, storeIso: iso(NOW) })
    expect(intervalDue('', 60, NOW)).toEqual({ due: true, storeIso: iso(NOW) })
    expect(intervalDue(undefined, 60, NOW)).toEqual({ due: true, storeIso: iso(NOW) })
  })

  it('fires once and reseeds on an unparseable stored value', () => {
    expect(intervalDue('not-a-time', 60, NOW)).toEqual({ due: true, storeIso: iso(NOW) })
    expect(intervalDue('2026-13-40T99:99:99Z', 60, NOW)).toEqual({ due: true, storeIso: iso(NOW) })
  })

  it('is due only once the whole interval has elapsed', () => {
    const hourAgo = iso(NOW - 3_600_000)
    expect(intervalDue(hourAgo, 60, NOW)).toEqual({ due: true, storeIso: iso(NOW) })
    expect(intervalDue(hourAgo, 120, NOW)).toEqual({ due: false, storeIso: null })
    expect(intervalDue(iso(NOW - 3_599_999), 60, NOW)).toEqual({ due: false, storeIso: null })
    expect(intervalDue(iso(NOW + 60_000), 60, NOW)).toEqual({ due: false, storeIso: null })
  })

  it('never fires at zero or negative minutes', () => {
    expect(intervalDue(null, 0, NOW)).toEqual({ due: false, storeIso: null })
    expect(intervalDue(iso(NOW - 10 * 3_600_000), 0, NOW)).toEqual({
      due: false,
      storeIso: null,
    })
    expect(intervalDue(null, -5, NOW)).toEqual({ due: false, storeIso: null })
  })
})

describe('latchEpochMs', () => {
  it('parses a stored latch and refuses damaged values', () => {
    expect(latchEpochMs(iso(NOW))).toBe(NOW)
    expect(latchEpochMs('garbage')).toBeNull()
    expect(latchEpochMs(null)).toBeNull()
    expect(latchEpochMs(undefined)).toBeNull()
  })
})
