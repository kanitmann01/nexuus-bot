// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Snapshot, WorkbookRow } from '../../shared/workbook'
import { computeDelta, selectBaseline } from './delta'

const DAY_MS = 86_400_000

const row = (id: string, overrides: Partial<Omit<WorkbookRow, 'id'>> = {}): WorkbookRow => ({
  id,
  text: 'text',
  amountCents: '100',
  updatedAt: '2026-03-01T09:00:00Z',
  ...overrides,
})

/** Freezes recursively so any in-place mutation throws in strict mode. */
const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) {
      deepFreeze(child)
    }
    Object.freeze(value)
  }
  return value
}

const empty = { added: [], removed: [], changed: [] }

describe('computeDelta', () => {
  it('returns an empty delta for empty inputs', () => {
    expect(computeDelta([], [])).toEqual(empty)
  })

  it('returns an empty delta when nothing changed', () => {
    const rows = [row('a'), row('b', { text: 'Café ☕' })]

    expect(
      computeDelta(
        rows,
        rows.map((r) => ({ ...r })),
      ),
    ).toEqual(empty)
  })

  it('reports rows only in current as added (not removed)', () => {
    expect(computeDelta([], [row('a')])).toEqual({ ...empty, added: [row('a')] })
    expect(computeDelta([row('a')], [row('a'), row('b')])).toEqual({ ...empty, added: [row('b')] })
  })

  it('reports rows only in baseline as removed (not added)', () => {
    expect(computeDelta([row('a')], [])).toEqual({ ...empty, removed: [row('a')] })
    expect(computeDelta([row('a'), row('b')], [row('b')])).toEqual({
      ...empty,
      removed: [row('a')],
    })
  })

  it('reports a text change with the before and after rows', () => {
    const before = row('a', { text: 'old' })
    const after = row('a', { text: 'new' })

    expect(computeDelta([before], [after])).toEqual({ ...empty, changed: [{ before, after }] })
  })

  it('reports an amount change', () => {
    const before = row('a', { amountCents: '100' })
    const after = row('a', { amountCents: '101' })

    expect(computeDelta([before], [after])).toEqual({ ...empty, changed: [{ before, after }] })
  })

  it('reports an updatedAt change as an ordinary change (no window filtering on row data)', () => {
    const before = row('a', { updatedAt: '2026-03-01T09:00:00Z' })
    const after = row('a', { updatedAt: '2026-03-01T09:00:01Z' })

    expect(computeDelta([before], [after])).toEqual({ ...empty, changed: [{ before, after }] })
  })

  it('distinguishes amounts beyond 2^53 that Number would collapse', () => {
    const before = row('a', { amountCents: '9007199254740993' })
    const after = row('a', { amountCents: '9007199254740992' })

    expect(Number(before.amountCents)).toBe(Number(after.amountCents))
    expect(computeDelta([before], [after]).changed).toEqual([{ before, after }])
    expect(computeDelta([before], [{ ...before }])).toEqual(empty)
  })

  it('compares amounts and text by exact string equality', () => {
    expect(
      computeDelta([row('a', { amountCents: '10' })], [row('a', { amountCents: '010' })]).changed,
    ).toHaveLength(1)
    expect(
      computeDelta([row('a', { text: 'x' })], [row('a', { text: 'x ' })]).changed,
    ).toHaveLength(1)
    // 'é' precomposed vs 'e' + combining acute: different strings, so a change.
    expect(
      computeDelta([row('a', { text: '\u00e9' })], [row('a', { text: 'e\u0301' })]).changed,
    ).toHaveLength(1)
  })

  it('treats ids that differ only in case as different rows', () => {
    expect(computeDelta([row('a')], [row('A')])).toEqual({
      added: [row('A')],
      removed: [row('a')],
      changed: [],
    })
  })

  it('classifies added, removed and changed in one pass', () => {
    const baseline = [row('keep'), row('gone'), row('edit', { text: 'before' })]
    const current = [row('keep'), row('edit', { text: 'after' }), row('new')]

    expect(computeDelta(baseline, current)).toEqual({
      added: [row('new')],
      removed: [row('gone')],
      changed: [{ before: row('edit', { text: 'before' }), after: row('edit', { text: 'after' }) }],
    })
  })

  it('sorts every list by id in code-point order (not locale, not insertion)', () => {
    const ids = ['é', 'a', '10', 'B', '9']
    const expectedOrder = ['10', '9', 'B', 'a', 'é']

    const added = computeDelta(
      [],
      ids.map((id) => row(id)),
    ).added.map((r) => r.id)
    const removed = computeDelta(
      ids.map((id) => row(id)),
      [],
    ).removed.map((r) => r.id)
    const changed = computeDelta(
      ids.map((id) => row(id, { text: 'before' })),
      ids.map((id) => row(id, { text: 'after' })),
    ).changed.map((c) => c.after.id)

    expect(added).toEqual(expectedOrder)
    expect(removed).toEqual(expectedOrder)
    expect(changed).toEqual(expectedOrder)
  })

  it('orders astral code points after BMP ones (code point, not UTF-16 code unit)', () => {
    // U+FF5E < U+1F600 by code point, but the emoji's high surrogate 0xD83D < 0xFF5E.
    const ids = ['\u{1F600}', '\uFF5E']

    expect(
      computeDelta(
        [],
        ids.map((id) => row(id)),
      ).added.map((r) => r.id),
    ).toEqual(['\uFF5E', '\u{1F600}'])
  })

  it('produces the same result regardless of input order', () => {
    const baseline = [row('b'), row('a'), row('c', { text: 'x' })]
    const current = [row('c', { text: 'y' }), row('d'), row('a')]

    expect(computeDelta(baseline, current)).toEqual(
      computeDelta([...baseline].reverse(), [...current].reverse()),
    )
  })

  it('does not mutate its inputs', () => {
    const baseline = deepFreeze([row('b'), row('a', { text: 'old' }), row('z')])
    const current = deepFreeze([row('c'), row('a', { text: 'new' }), row('b')])
    const baselineCopy = structuredClone(baseline)
    const currentCopy = structuredClone(current)

    expect(() => computeDelta(baseline, current)).not.toThrow()
    expect(baseline).toEqual(baselineCopy)
    expect(current).toEqual(currentCopy)
  })

  it('is deterministic across repeated calls', () => {
    const baseline = [row('a'), row('b', { text: 'x' })]
    const current = [row('b', { text: 'y' }), row('c')]

    expect(computeDelta(baseline, current)).toEqual(computeDelta(baseline, current))
  })
})

const snap = (capturedAt: number, ...ids: string[]): Snapshot => ({
  capturedAt,
  rows: ids.map((id) => row(id)),
})

describe('selectBaseline', () => {
  const now = Date.UTC(2026, 2, 10, 12, 0, 0)
  const edge = now - DAY_MS

  it('returns no snapshot for an empty list', () => {
    expect(selectBaseline([], now)).toEqual({ snapshot: null, windowCovered: false })
  })

  it('picks the newest snapshot at or before now minus 24h', () => {
    const snapshots = [snap(edge - 3 * DAY_MS), snap(edge - DAY_MS), snap(edge - 1000), snap(now)]

    expect(selectBaseline(snapshots, now)).toEqual({
      snapshot: snapshots[2],
      windowCovered: true,
    })
  })

  it('includes a snapshot exactly at now minus 24h', () => {
    const snapshots = [snap(edge - 5000), snap(edge), snap(edge + 1)]

    expect(selectBaseline(snapshots, now)).toEqual({ snapshot: snapshots[1], windowCovered: true })
  })

  it('excludes a snapshot one millisecond after now minus 24h', () => {
    const snapshots = [snap(edge + 1), snap(now - 1000)]

    expect(selectBaseline(snapshots, now)).toEqual({
      snapshot: snapshots[0],
      windowCovered: false,
    })
  })

  it('falls back to the oldest snapshot, window not covered, when all are newer', () => {
    const snapshots = [snap(now - 1000), snap(now - 3_600_000), snap(now - 7_200_000)]

    expect(selectBaseline(snapshots, now)).toEqual({
      snapshot: snapshots[2],
      windowCovered: false,
    })
  })

  it('handles a single snapshot on either side of the window', () => {
    const old = snap(now - 2 * DAY_MS)
    const recent = snap(now - 5000)

    // Two days old is beyond the one-hour tolerance past the 24h edge: the
    // baseline is still used, but the window is not claimed as covered.
    expect(selectBaseline([old], now)).toEqual({ snapshot: old, windowCovered: false })
    expect(selectBaseline([recent], now)).toEqual({ snapshot: recent, windowCovered: false })
  })

  it('does not claim a covered 24h window for a three-day-old baseline', () => {
    const threeDaysOld = snap(now - 3 * DAY_MS)
    const result = selectBaseline([threeDaysOld], now)
    expect(result.snapshot).toBe(threeDaysOld)
    expect(result.windowCovered).toBe(false)
    // Exactly one tolerance hour past the edge still covers; one ms beyond does not.
    expect(selectBaseline([snap(now - DAY_MS - 3_600_000)], now).windowCovered).toBe(true)
    expect(selectBaseline([snap(now - DAY_MS - 3_600_001)], now).windowCovered).toBe(false)
  })

  it('treats a snapshot taken exactly now (or in the future) as newer than the window', () => {
    const atNow = snap(now)
    const future = snap(now + 5000)

    expect(selectBaseline([atNow, future], now)).toEqual({
      snapshot: atNow,
      windowCovered: false,
    })
  })

  it('gives the same answer for any input order', () => {
    const snapshots = [
      snap(edge - 3 * DAY_MS, 'a'),
      snap(edge - DAY_MS, 'b'),
      snap(edge - 10, 'c'),
      snap(edge + 10, 'd'),
      snap(now, 'e'),
    ]
    const expected = selectBaseline(snapshots, now)

    expect(expected.snapshot).toBe(snapshots[2])
    expect(selectBaseline([...snapshots].reverse(), now)).toEqual(expected)
    expect(
      selectBaseline(
        [snapshots[3], snapshots[0], snapshots[4], snapshots[2], snapshots[1]] as Snapshot[],
        now,
      ),
    ).toEqual(expected)
  })

  it('gives the same oldest-fallback answer for unsorted input', () => {
    const snapshots = [snap(now - 10, 'a'), snap(now - 5000, 'b'), snap(now - 100, 'c')]

    expect(selectBaseline(snapshots, now)).toEqual({ snapshot: snapshots[1], windowCovered: false })
  })

  it('does not mutate its input (order or contents)', () => {
    const snapshots = deepFreeze([
      snap(now - 10, 'a'),
      snap(edge - 5, 'b'),
      snap(edge - DAY_MS, 'c'),
    ])
    const copy = structuredClone(snapshots)

    expect(() => selectBaseline(snapshots, now)).not.toThrow()
    expect(snapshots).toEqual(copy)
  })

  it.each([
    ['US spring-forward 2026-03-08', Date.UTC(2026, 2, 8, 10, 0, 0)],
    ['US fall-back 2026-11-01', Date.UTC(2026, 10, 1, 9, 30, 0)],
    ['EU spring-forward 2026-03-29', Date.UTC(2026, 2, 29, 1, 0, 0)],
    ['EU fall-back 2026-10-25', Date.UTC(2026, 9, 25, 1, 0, 0)],
  ])('uses exactly 86_400_000 ms across a DST change (%s)', (_name, dstNow) => {
    const dstEdge = dstNow - DAY_MS
    const snapshots = [
      snap(dstEdge - 1, 'before'),
      snap(dstEdge, 'edge'),
      snap(dstEdge + 1, 'after'),
    ]

    const picked = selectBaseline(snapshots, dstNow)

    expect(picked.windowCovered).toBe(true)
    expect(picked.snapshot?.rows.map((r) => ('id' in r ? r.id : ''))).toEqual(['edge'])
    // A wall-clock "same time yesterday" would be 23h or 25h away; it must not matter.
    expect(selectBaseline([snap(dstEdge + 3_600_000)], dstNow).windowCovered).toBe(false)
    expect(selectBaseline([snap(dstEdge - 3_600_000)], dstNow).windowCovered).toBe(true)
  })
})
