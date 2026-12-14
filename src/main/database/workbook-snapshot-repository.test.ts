// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from './database'
import { workbookSnapshots } from './schema'
import {
  listSnapshots,
  pruneSnapshots,
  saveSnapshotIfChanged,
} from './workbook-snapshot-repository'

/*
 * Pinned decisions beyond the interface spec:
 *  - `saveSnapshotIfChanged` with a `capturedAt` that already exists is IGNORED:
 *    it returns false and the stored snapshot keeps its original rows.
 *  - `listSnapshots` is ordered by `capturedAt` ascending (oldest first).
 *  - The very first snapshot is stored even when it has zero rows.
 */

const DAY_MS = 86_400_000
const NOW = Date.UTC(2026, 2, 10, 12, 0, 0)

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-workbook-snapshots-'))
  temporaryDirectories.push(directory)
  return directory
}

const open = (directory: string): DatabaseHandle => {
  const handle = openDatabase(directory)
  openHandles.push(handle)
  return handle
}

const freshDatabase = (): DatabaseHandle => open(freshDirectory())

// Snapshots are keyed by data source (#104): one per-test folder, resolved as production does.
let source = ''
beforeEach(() => {
  source = resolve(freshDirectory())
})

afterEach(() => {
  for (const handle of openHandles.splice(0)) {
    handle.close()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const row = (id: string, overrides: Partial<Omit<WorkbookRow, 'id'>> = {}): WorkbookRow => ({
  id,
  text: 'text',
  amountCents: '100',
  updatedAt: '2026-03-01T09:00:00Z',
  ...overrides,
})

/** Distinct rows per tag so save-if-changed never skips a snapshot by accident. */
const rowsFor = (tag: string): WorkbookRow[] => [row('a', { text: tag })]

const capturedAts = (database: DatabaseHandle): number[] =>
  listSnapshots(database, source).map((snapshot) => snapshot.capturedAt)

describe('workbook snapshot repository: save and list', () => {
  it('lists nothing for a fresh store', () => {
    expect(listSnapshots(freshDatabase(), source)).toEqual([])
  })

  it('stores the first snapshot and returns true', () => {
    const database = freshDatabase()
    const rows = [row('a'), row('b', { text: 'Café ☕' })]

    expect(saveSnapshotIfChanged(database, 1000, rows, source)).toBe(true)
    expect(listSnapshots(database, source)).toEqual([{ capturedAt: 1000, rows }])
  })

  it('stores a first snapshot with zero rows', () => {
    const database = freshDatabase()

    expect(saveSnapshotIfChanged(database, 1000, [], source)).toBe(true)
    expect(listSnapshots(database, source)).toEqual([{ capturedAt: 1000, rows: [] }])
    expect(saveSnapshotIfChanged(database, 2000, [], source)).toBe(false)
  })

  it('returns false and stores nothing for rows identical to the newest snapshot', () => {
    const database = freshDatabase()
    const rows = [row('a'), row('b')]

    expect(saveSnapshotIfChanged(database, 1000, rows, source)).toBe(true)
    expect(
      saveSnapshotIfChanged(
        database,
        2000,
        rows.map((r) => ({ ...r })),
        source,
      ),
    ).toBe(false)
    expect(capturedAts(database)).toEqual([1000])
  })

  it.each([
    ['text', { text: 'changed' }],
    ['amount', { amountCents: '101' }],
    ['updatedAt', { updatedAt: '2026-03-01T09:00:01Z' }],
  ])('returns true when a row %s changed', (_name, overrides) => {
    const database = freshDatabase()

    expect(saveSnapshotIfChanged(database, 1000, [row('a')], source)).toBe(true)
    expect(saveSnapshotIfChanged(database, 2000, [row('a', overrides)], source)).toBe(true)
    expect(capturedAts(database)).toEqual([1000, 2000])
  })

  it('returns true when a row is added or removed', () => {
    const database = freshDatabase()

    expect(saveSnapshotIfChanged(database, 1000, [row('a')], source)).toBe(true)
    expect(saveSnapshotIfChanged(database, 2000, [row('a'), row('b')], source)).toBe(true)
    expect(saveSnapshotIfChanged(database, 3000, [row('b')], source)).toBe(true)
    expect(saveSnapshotIfChanged(database, 4000, [], source)).toBe(true)
    expect(capturedAts(database)).toEqual([1000, 2000, 3000, 4000])
  })

  it('compares against the newest snapshot only, so a revert is stored again', () => {
    const database = freshDatabase()

    expect(saveSnapshotIfChanged(database, 1000, rowsFor('one'), source)).toBe(true)
    expect(saveSnapshotIfChanged(database, 2000, rowsFor('two'), source)).toBe(true)
    expect(saveSnapshotIfChanged(database, 3000, rowsFor('one'), source)).toBe(true)
    expect(capturedAts(database)).toEqual([1000, 2000, 3000])
  })

  it('lists snapshots ordered by capturedAt regardless of insertion order', () => {
    const database = freshDatabase()

    saveSnapshotIfChanged(database, 3000, rowsFor('three'), source)
    saveSnapshotIfChanged(database, 1000, rowsFor('one'), source)
    saveSnapshotIfChanged(database, 2000, rowsFor('two'), source)

    expect(listSnapshots(database, source)).toEqual([
      { capturedAt: 1000, rows: rowsFor('one') },
      { capturedAt: 2000, rows: rowsFor('two') },
      { capturedAt: 3000, rows: rowsFor('three') },
    ])
  })

  it('ignores a second snapshot with an existing capturedAt and keeps the first rows', () => {
    const database = freshDatabase()

    expect(saveSnapshotIfChanged(database, 1000, rowsFor('first'), source)).toBe(true)
    expect(saveSnapshotIfChanged(database, 1000, rowsFor('second'), source)).toBe(false)
    expect(listSnapshots(database, source)).toEqual([{ capturedAt: 1000, rows: rowsFor('first') }])
  })

  it('round-trips amounts beyond 2^53, negatives and unicode exactly', () => {
    const database = freshDatabase()
    const rows = [
      row('big', { amountCents: '9007199254740993' }),
      row('huge', { amountCents: '123456789012345678901234567890' }),
      row('neg', { amountCents: '-9007199254740993' }),
      row('uni', { text: 'Café ☕ 注文 🖊️ "quoted", with\nnewline' }),
    ]

    saveSnapshotIfChanged(database, 1000, rows, source)

    const [snapshot] = listSnapshots(database, source)
    expect(snapshot?.rows).toEqual(rows)
    expect((snapshot?.rows as WorkbookRow[] | undefined)?.map((r) => typeof r.amountCents)).toEqual(
      ['string', 'string', 'string', 'string'],
    )
  })

  it('preserves row order inside a snapshot', () => {
    const database = freshDatabase()
    const rows = [row('z'), row('a'), row('m')]

    saveSnapshotIfChanged(database, 1000, rows, source)

    expect(
      (listSnapshots(database, source)[0]?.rows as WorkbookRow[] | undefined)?.map((r) => r.id),
    ).toEqual(['z', 'a', 'm'])
  })

  it('does not mutate the rows it is given', () => {
    const database = freshDatabase()
    const rows = Object.freeze([Object.freeze(row('a')), Object.freeze(row('b'))]) as WorkbookRow[]

    expect(() => saveSnapshotIfChanged(database, 1000, rows, source)).not.toThrow()
  })

  it('persists snapshots across closing and reopening the database', () => {
    const directory = freshDirectory()
    const first = open(directory)
    saveSnapshotIfChanged(first, 1000, [row('a', { amountCents: '9007199254740993' })], source)
    first.close()
    openHandles.splice(openHandles.indexOf(first), 1)

    const reopened = open(directory)

    expect(listSnapshots(reopened, source)).toEqual([
      { capturedAt: 1000, rows: [row('a', { amountCents: '9007199254740993' })] },
    ])
  })
})

describe('workbook snapshot repository: pruneSnapshots', () => {
  const seed = (database: DatabaseHandle, ...times: number[]): void => {
    for (const time of times) {
      expect(saveSnapshotIfChanged(database, time, rowsFor(`at-${time}`), source)).toBe(true)
    }
  }

  it('deletes nothing and returns 0 for an empty store', () => {
    const database = freshDatabase()

    expect(pruneSnapshots(database, NOW, source)).toBe(0)
    expect(listSnapshots(database, source)).toEqual([])
  })

  it('never deletes the only snapshot, however old', () => {
    const database = freshDatabase()
    seed(database, NOW - 400 * DAY_MS)

    expect(pruneSnapshots(database, NOW, source)).toBe(0)
    expect(capturedAts(database)).toEqual([NOW - 400 * DAY_MS])
  })

  it('keeps the only snapshot when it is recent too', () => {
    const database = freshDatabase()
    seed(database, NOW - 1000)

    expect(pruneSnapshots(database, NOW, source)).toBe(0)
    expect(capturedAts(database)).toEqual([NOW - 1000])
  })

  it('keeps the baseline for now and everything newer, deleting older snapshots', () => {
    const database = freshDatabase()
    const times = [
      NOW - 72 * 3_600_000,
      NOW - 48 * 3_600_000,
      NOW - 25 * 3_600_000,
      NOW - 10 * 3_600_000,
      NOW - 3_600_000,
    ]
    seed(database, ...times)

    expect(pruneSnapshots(database, NOW, source)).toBe(2)
    expect(capturedAts(database)).toEqual([times[2], times[3], times[4]])
  })

  it('treats a snapshot exactly at now minus 24h as the baseline (kept) and deletes older ones', () => {
    const database = freshDatabase()
    const edge = NOW - DAY_MS
    seed(database, edge - 1, edge, edge + 1)

    expect(pruneSnapshots(database, NOW, source)).toBe(1)
    expect(capturedAts(database)).toEqual([edge, edge + 1])
  })

  it('does not treat a snapshot one ms inside the window as the baseline', () => {
    const database = freshDatabase()
    const edge = NOW - DAY_MS
    seed(database, edge - 2 * DAY_MS, edge - 5000, edge + 1)

    expect(pruneSnapshots(database, NOW, source)).toBe(1)
    expect(capturedAts(database)).toEqual([edge - 5000, edge + 1])
  })

  it('keeps everything when every snapshot is newer than the window (oldest is the baseline)', () => {
    const database = freshDatabase()
    seed(database, NOW - 3 * 3_600_000, NOW - 2 * 3_600_000, NOW - 3_600_000)

    expect(pruneSnapshots(database, NOW, source)).toBe(0)
    expect(capturedAts(database)).toHaveLength(3)
  })

  it('keeps only the baseline when it is the newest snapshot', () => {
    const database = freshDatabase()
    seed(database, NOW - 10 * DAY_MS, NOW - 5 * DAY_MS, NOW - 2 * DAY_MS)

    expect(pruneSnapshots(database, NOW, source)).toBe(2)
    expect(capturedAts(database)).toEqual([NOW - 2 * DAY_MS])
  })

  it('is idempotent', () => {
    const database = freshDatabase()
    seed(database, NOW - 5 * DAY_MS, NOW - 3 * DAY_MS, NOW - 1000)

    expect(pruneSnapshots(database, NOW, source)).toBe(1)
    expect(pruneSnapshots(database, NOW, source)).toBe(0)
    expect(capturedAts(database)).toEqual([NOW - 3 * DAY_MS, NOW - 1000])
  })

  it('preserves the surviving snapshots rows untouched', () => {
    const database = freshDatabase()
    const rows = [row('big', { amountCents: '9007199254740993' })]
    saveSnapshotIfChanged(database, NOW - 5 * DAY_MS, rowsFor('old'), source)
    saveSnapshotIfChanged(database, NOW - 2 * DAY_MS, rows, source)

    pruneSnapshots(database, NOW, source)

    expect(listSnapshots(database, source)).toEqual([{ capturedAt: NOW - 2 * DAY_MS, rows }])
  })
})

describe('pre-cap legacy snapshots (migration edge)', () => {
  it('loads a stored row whose amount exceeds the intake digit cap', () => {
    const database = freshDatabase()
    // Written before the 128-digit intake cap existed: storage reads use the
    // looser stored-row schema, so history loads instead of failing parse.
    const huge = '9'.repeat(400)
    const stored = [{ id: 'a', text: 'old', amountCents: huge, updatedAt: '2026-03-01T00:00:00Z' }]
    database.orm
      .insert(workbookSnapshots)
      .values({ sourcePath: source, capturedAt: 1000, rows: JSON.stringify(stored) })
      .run()

    const [snapshot] = listSnapshots(database, source)
    const first = snapshot?.rows[0] as WorkbookRow | undefined
    expect(first?.amountCents).toBe(huge)
  })
})
