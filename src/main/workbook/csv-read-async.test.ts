// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listSnapshots } from '../database/workbook-snapshot-repository'
import { parseWorkbookCsv } from './csv-workbook'
import { readWorkbookDelta, WorkbookDeltaError } from './workbook-delta-service'

/*
 * Contract pinned by this file (issue #112, criterion 2):
 *  - `readWorkbookDelta` does not hold the event loop for the whole read of a ~50k-row workbook:
 *    a `setImmediate` callback scheduled just before the call runs BEFORE the returned promise
 *    settles (`setTimeout(0)` is deliberately not used: a 1 ms timer can legitimately fire after a
 *    fast async read has already settled, which would make the test flaky). (A fully synchronous implementation cannot pass this: its result is
 *    already settled before any macrotask can run.) The assertion is on ordering, not on elapsed
 *    time, so it is deterministic on any machine.
 *  - Results are unchanged: stored rows equal `parseWorkbookCsv` output, and the delta is exact.
 *  - Failures keep the existing `WorkbookDeltaError` codes.
 *
 * No product symbol is imported that does not exist today; `readWorkbookDelta` is merely awaited.
 * Existing synchronous callers/tests are expected to be updated by the builder to await it.
 */

const HOUR_MS = 3_600_000
const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HEADER = 'id,text,amount_cents,updated_at'
const ROW_COUNT = 50_000

const fixtureRows = parseWorkbookCsv(
  readFileSync(join(__dirname, '__fixtures__', 'sample', 'workbook.csv'), 'utf8'),
)

/** 50k rows derived from the committed fixture rows (unique ids, same text/amount/date mix). */
const generateRows = (count: number): WorkbookRow[] =>
  Array.from({ length: count }, (_, index) => {
    const template = fixtureRows[index % fixtureRows.length] as WorkbookRow
    return { ...template, id: `row-${index}` }
  })

const csvField = (value: string): string =>
  /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value

const toCsv = (rows: readonly WorkbookRow[]): string =>
  `${[
    HEADER,
    ...rows.map((row) =>
      [row.id, row.text, row.amountCents, row.updatedAt].map(csvField).join(','),
    ),
  ].join('\n')}\n`

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

const freshDatabase = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory('nexuus-async-db-'))
  openHandles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of openHandles.splice(0)) handle.close()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const sourceWith = (content: string): string => {
  const directory = freshDirectory('nexuus-async-source-')
  writeFileSync(join(directory, 'workbook.csv'), content)
  return directory
}

/** Runs `read`, recording whether a setImmediate scheduled just before it fired before it settled. */
const observeEventLoop = async (read: () => unknown) => {
  const order: string[] = []
  const ticks = [
    new Promise<void>((resolve) =>
      setImmediate(() => {
        order.push('setImmediate')
        resolve()
      }),
    ),
  ]
  const result = await read()
  order.push('settled')
  await Promise.all(ticks)
  return { order, result }
}

const errorOf = async (run: () => unknown): Promise<WorkbookDeltaError> => {
  try {
    await run()
  } catch (error) {
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    return error as WorkbookDeltaError
  }
  throw new Error('expected a WorkbookDeltaError')
}

describe('readWorkbookDelta does not block the event loop on a 50k-row workbook', () => {
  it('lets the event loop turn before the first read settles', async () => {
    const rows = generateRows(ROW_COUNT)
    const directory = sourceWith(toCsv(rows))
    const db = freshDatabase()

    const { order, result } = await observeEventLoop(() =>
      readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }),
    )

    expect(order.indexOf('setImmediate')).toBeLessThan(order.indexOf('settled'))
    expect(result).toEqual({
      status: 'no-baseline',
      baselineCapturedAt: null,
      windowCovered: false,
      delta: { added: [], removed: [], changed: [] },
    })
  })

  it('lets the event loop turn before a second read (one change) settles', async () => {
    const rows = generateRows(ROW_COUNT)
    const directory = sourceWith(toCsv(rows))
    const db = freshDatabase()
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    const edited = rows.map((row, index) => (index === 7 ? { ...row, text: 'edited' } : row))
    writeFileSync(join(directory, 'workbook.csv'), toCsv(edited))

    const { order, result } = await observeEventLoop(() =>
      readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + 25 * HOUR_MS }),
    )

    expect(order.indexOf('setImmediate')).toBeLessThan(order.indexOf('settled'))
    expect(result).toEqual({
      status: 'ok',
      baselineCapturedAt: T0,
      windowCovered: true,
      delta: {
        added: [],
        removed: [],
        changed: [{ before: rows[7], after: edited[7] }],
      },
    })
  })
})

describe('readWorkbookDelta results are unchanged by the async read', () => {
  it('stores exactly the rows today’s parser returns for the same file', async () => {
    const rows = generateRows(ROW_COUNT)
    const directory = sourceWith(toCsv(rows))
    const db = freshDatabase()

    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    const parsedToday = parseWorkbookCsv(readFileSync(join(directory, 'workbook.csv'), 'utf8'))
    const stored = listSnapshots(db)
    expect(stored).toHaveLength(1)
    expect(stored[0]?.capturedAt).toBe(T0)
    expect(stored[0]?.rows).toHaveLength(ROW_COUNT)
    expect(stored[0]?.rows).toEqual(parsedToday)
    expect(parsedToday).toEqual(rows)
  })

  it('still reads multi-byte text, quoted commas and embedded newlines exactly', async () => {
    const rows: WorkbookRow[] = [
      {
        id: 'a',
        text: 'Café ☕, "quoted"',
        amountCents: '9007199254740995',
        updatedAt: '2026-03-01T00:00:00Z',
      },
      { id: 'b', text: 'Line one\nLine two', amountCents: '-5', updatedAt: '2026-03-02T00:00:00Z' },
    ]
    const db = freshDatabase()

    await readWorkbookDelta({ db, dataSourcePath: sourceWith(toCsv(rows)), now: T0 })

    expect(listSnapshots(db)[0]?.rows).toEqual(rows)
  })

  it('reports added, removed and changed rows exactly for a 50k-row second read', async () => {
    const rows = generateRows(ROW_COUNT)
    const directory = sourceWith(toCsv(rows))
    const db = freshDatabase()
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    const next: WorkbookRow[] = [
      ...rows
        .filter((row) => row.id !== 'row-3')
        .map((row) => (row.id === 'row-9' ? { ...row, amountCents: '42' } : row)),
      { id: 'zz-new', text: 'new', amountCents: '1', updatedAt: '2026-03-04T00:00:00Z' },
    ]
    writeFileSync(join(directory, 'workbook.csv'), toCsv(next))

    const result = await readWorkbookDelta({
      db,
      dataSourcePath: directory,
      now: T0 + 25 * HOUR_MS,
    })

    expect(result).toEqual({
      status: 'ok',
      baselineCapturedAt: T0,
      windowCovered: true,
      delta: {
        added: [{ id: 'zz-new', text: 'new', amountCents: '1', updatedAt: '2026-03-04T00:00:00Z' }],
        removed: [rows[3]],
        changed: [{ before: rows[9], after: { ...(rows[9] as WorkbookRow), amountCents: '42' } }],
      },
    })
  })
})

describe('readWorkbookDelta error codes are unchanged by the async read', () => {
  it('rejects with no_data_source when no data source is set', async () => {
    const db = freshDatabase()

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: null, now: T0 }))).code,
    ).toBe('no_data_source')
    expect(listSnapshots(db)).toEqual([])
  })

  it('rejects with file_missing when workbook.csv does not exist', async () => {
    const db = freshDatabase()
    const directory = freshDirectory('nexuus-async-empty-')

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }))).code,
    ).toBe('file_missing')
    expect(listSnapshots(db)).toEqual([])
  })

  it('rejects with file_missing when the data folder does not exist', async () => {
    const db = freshDatabase()
    const missing = join(freshDirectory('nexuus-async-parent-'), 'nope')

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: missing, now: T0 }))).code,
    ).toBe('file_missing')
  })

  it('rejects with file_missing when workbook.csv is a directory', async () => {
    const db = freshDatabase()
    const directory = freshDirectory('nexuus-async-dirfile-')
    mkdirSync(join(directory, 'workbook.csv'))

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }))).code,
    ).toBe('file_missing')
  })

  it('rejects with invalid_csv for a malformed workbook and stores nothing', async () => {
    const db = freshDatabase()
    const directory = sourceWith('id,text\na,b\n')

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }))).code,
    ).toBe('invalid_csv')
    expect(listSnapshots(db)).toEqual([])
  })

  it('rejects a 50k-row workbook with one bad amount as invalid_csv', async () => {
    const rows = generateRows(ROW_COUNT)
    const lines = toCsv(rows).replace('row-40000,', 'row-40000-x,').split('\n')
    const brokenIndex = lines.findIndex((line) => line.startsWith('row-40000-x,'))
    lines[brokenIndex] = 'row-40000-x,text,12.5,2026-03-01T00:00:00Z'
    const db = freshDatabase()

    expect(
      (
        await errorOf(() =>
          readWorkbookDelta({ db, dataSourcePath: sourceWith(lines.join('\n')), now: T0 }),
        )
      ).code,
    ).toBe('invalid_csv')
    expect(listSnapshots(db)).toEqual([])
  })
})
