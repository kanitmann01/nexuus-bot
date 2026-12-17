// @vitest-environment node
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { DATA_SOURCE_SETTING_KEY, deleteSetting, setSetting } from '../database/settings-repository'
import { listSnapshots } from '../database/workbook-snapshot-repository'
import { setSettingEntry } from '../settings/settings-store'
import { xlsxOf } from './__fixtures__/xlsx-builder'
import {
  chooseWorkbookFile,
  MAX_WORKBOOK_BYTES,
  previewWorkbook,
  readWorkbookDelta,
  WorkbookDeltaError,
} from './workbook-delta-service'

/*
 * Stable `WorkbookDeltaError.code` values (the contract these tests pin):
 *   no_data_source  `dataSourcePath` is null
 *   file_missing    `<dataSourcePath>/workbook.csv` does not exist (or the folder does not)
 *   invalid_csv     the file exists but `parseWorkbookCsv` rejected it
 *   file_too_large  the file is over the byte ceiling
 *   worker_failed   the parse worker crashed or timed out (not the file's fault)
 * On any of these errors no snapshot is written and nothing is pruned.
 *
 * Pinned behaviour beyond the interface spec:
 *  - "no baseline" means there were NO snapshots before this call. The current rows are
 *    stored as the first snapshot (captured at `now`) and the result is
 *    { status: 'no-baseline', baselineCapturedAt: null, windowCovered: false, empty delta }.
 *  - A later call whose window is not covered uses the oldest snapshot:
 *    status 'ok', windowCovered false, baselineCapturedAt = that snapshot's capturedAt.
 */

const HOUR_MS = 3_600_000
const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HEADER = 'id,text,amount_cents,updated_at'

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

const freshDatabase = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory('nexuus-workbook-db-'))
  openHandles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of openHandles.splice(0)) {
    handle.close()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const csv = (...lines: string[]): string => `${[HEADER, ...lines].join('\n')}\n`

const sourceWith = (content: string): string => {
  const directory = freshDirectory('nexuus-workbook-source-')
  writeFileSync(join(directory, 'workbook.csv'), content)
  return directory
}

const writeWorkbook = (directory: string, content: string): void => {
  writeFileSync(join(directory, 'workbook.csv'), content)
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

const emptyDelta = { added: [], removed: [], changed: [] }

it('retains baseline history across pause and refuses work from an interrupted read epoch', async () => {
  const db = freshDatabase()
  const directory = sourceWith(csv('a,First,100,2026-03-03T08:00:00Z'))
  const read = (now: number) => readWorkbookDelta({ db, dataSourcePath: directory, now })
  await read(T0)
  const stored = listSnapshots(db, directory)
  setSetting(db, 'workbook_paused', '0:incomplete')
  expect((await errorOf(() => read(T0 + HOUR_MS))).message).toMatch(/paused/i)
  setSettingEntry(db, 'workbook_paused', true)
  expect((await errorOf(() => read(T0 + HOUR_MS))).message).toMatch(/paused/i)
  expect((await errorOf(() => previewWorkbook({ db, dataSourcePath: directory }))).message).toMatch(
    /paused/i,
  )
  expect(listSnapshots(db, directory)).toEqual(stored)
  setSettingEntry(db, 'workbook_paused', false)
  await expect(
    readWorkbookDelta({
      db,
      dataSourcePath: directory,
      now: T0 + HOUR_MS,
      afterRowsRead: () => {
        setSettingEntry(db, 'workbook_paused', true)
        setSettingEntry(db, 'workbook_paused', false)
      },
    }),
  ).rejects.toMatchObject({ code: 'source_changed' })
  expect(listSnapshots(db, directory)).toEqual(stored)
})

const r = (id: string, text: string, amountCents: string, updatedAt: string) => ({
  id,
  text,
  amountCents,
  updatedAt,
})

describe('readWorkbookDelta: errors', () => {
  it('throws a typed no_data_source error when no data source is set', async () => {
    const db = freshDatabase()

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: null, now: T0 }))).code,
    ).toBe('no_data_source')
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM workbook_snapshots').get()).toEqual({
      n: 0,
    })
  })

  it.each([true, false])(
    'refuses a stale requested folder before reading rows (readOnly: %s)',
    async (readOnly) => {
      const db = freshDatabase()
      const folder = sourceWith(csv('a,before,100,2026-03-01T00:00:00Z'))
      const other = sourceWith(csv('b,elsewhere,300,2026-03-01T00:00:00Z'))
      setSetting(db, DATA_SOURCE_SETTING_KEY, folder)
      await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
      writeWorkbook(folder, csv('a,private,200,2026-03-01T00:00:00Z'))
      setSetting(db, DATA_SOURCE_SETTING_KEY, other)
      const afterRowsRead = vi.fn()
      await expect(
        readWorkbookDelta({
          db,
          dataSourcePath: folder,
          now: T0 + HOUR_MS,
          readOnly,
          afterRowsRead,
        }),
      ).rejects.toMatchObject({ code: 'source_changed' })
      expect(afterRowsRead).not.toHaveBeenCalled()
      expect(listSnapshots(db, resolve(folder))).toHaveLength(1)
      expect(listSnapshots(db, resolve(other))).toEqual([])
      // A bad file in the old folder must not even be opened to report a format error.
      writeWorkbook(folder, 'invalid')
      await expect(
        readWorkbookDelta({ db, dataSourcePath: folder, now: T0 + HOUR_MS, readOnly }),
      ).rejects.toMatchObject({ code: 'source_changed' })
    },
  )

  it('does not treat a failed final mapping check as verified legacy mode', async () => {
    const db = freshDatabase()
    const dataSourcePath = sourceWith(csv('a,before,100,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath, now: T0 })
    writeWorkbook(dataSourcePath, csv('a,changed,200,2026-03-01T00:00:00Z'))
    const mapping = vi.spyOn(await import('./workbook-mapping'), 'getWorkbookMapping')
    try {
      await expect(
        readWorkbookDelta({
          db,
          dataSourcePath,
          now: T0 + HOUR_MS,
          readOnly: true,
          afterRowsRead: () => {
            mapping.mockImplementationOnce(() => {
              throw new Error('settings unavailable')
            })
          },
        }),
      ).rejects.toMatchObject({ code: 'source_changed' })
    } finally {
      mapping.mockRestore()
    }
    expect(listSnapshots(db, resolve(dataSourcePath))).toHaveLength(1)
  })

  it.each(['default to saved', 'saved to saved', 'saved to default'])(
    'refuses a folder change (%s) when the first file is untouched',
    async (scenario) => {
      const db = freshDatabase()
      const folder = sourceWith(csv('a,before,100,2026-03-01T00:00:00Z'))
      const other = sourceWith(csv('b,elsewhere,300,2026-03-01T00:00:00Z'))
      if (scenario !== 'default to saved') setSetting(db, DATA_SOURCE_SETTING_KEY, folder)
      await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
      writeWorkbook(folder, csv('a,private,200,2026-03-01T00:00:00Z'))
      await expect(
        readWorkbookDelta({
          db,
          dataSourcePath: folder,
          now: T0 + HOUR_MS,
          readOnly: true,
          afterRowsRead: () =>
            scenario === 'saved to default'
              ? deleteSetting(db, DATA_SOURCE_SETTING_KEY)
              : setSetting(db, DATA_SOURCE_SETTING_KEY, other),
        }),
      ).rejects.toMatchObject({ code: 'source_changed' })
      expect(listSnapshots(db, resolve(folder))).toHaveLength(1)
      expect(listSnapshots(db, resolve(other))).toEqual([])
    },
  )

  it.each([false, true])(
    'detects an atomic replacement with the same size and timestamp (pending mapping: %s)',
    async (pending) => {
      const db = freshDatabase()
      const folder = sourceWith(csv('a,initial,100,2026-03-01T00:00:00Z'))
      const path = join(folder, 'workbook.csv')
      const next = join(folder, 'replacement.csv')
      if (pending) {
        const filePath = join(folder, 'picked.csv')
        writeFileSync(filePath, 'Pending mapping')
        chooseWorkbookFile({ db, dataSourcePath: folder, filePath, now: T0 })
      }
      await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
      writeWorkbook(folder, csv('a,old,200,2026-03-01T00:00:00Z'))
      writeFileSync(next, csv('a,new,300,2026-03-01T00:00:00Z'))
      for (const file of [path, next]) utimesSync(file, new Date(T0), new Date(T0))
      const read = { db, dataSourcePath: folder, now: T0 + HOUR_MS, readOnly: true }
      await expect(
        readWorkbookDelta({
          ...read,
          afterRowsRead: () => renameSync(next, path),
        }),
      ).rejects.toMatchObject({ code: 'source_changed' })
      expect(await readWorkbookDelta(read)).toMatchObject({
        delta: { changed: [{ before: { text: 'initial' }, after: { text: 'new' } }] },
      })
      expect(listSnapshots(db, resolve(folder))).toHaveLength(1)
    },
  )

  it('reads a workbook.xlsx when the folder has no workbook.csv', async () => {
    const db = freshDatabase()
    const directory = freshDirectory('nexuus-workbook-xlsx-')
    writeFileSync(
      join(directory, 'workbook.xlsx'),
      xlsxOf([
        {
          name: 'Sheet1',
          rows: [HEADER.split(','), ['a', 'one', '100', '2026-03-01T00:00:00Z']],
        },
      ]),
    )

    expect(await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })).toEqual({
      status: 'no-baseline',
      baselineCapturedAt: null,
      windowCovered: false,
      delta: emptyDelta,
    })
    expect(listSnapshots(db, resolve(directory))[0]?.rows).toEqual([
      { id: 'a', text: 'one', amountCents: '100', updatedAt: '2026-03-01T00:00:00Z' },
    ])
  })

  it('applies the byte ceiling to workbook.xlsx too', async () => {
    const db = freshDatabase()
    const directory = freshDirectory('nexuus-workbook-xlsx-large-')
    writeFileSync(join(directory, 'workbook.xlsx'), Buffer.alloc(MAX_WORKBOOK_BYTES + 1))

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }))).code,
    ).toBe('file_too_large')
    expect(listSnapshots(db, resolve(directory))).toEqual([])
  })

  it('keeps CSV precedence when the CSV is invalid and the xlsx is valid', async () => {
    const db = freshDatabase()
    const directory = freshDirectory('nexuus-workbook-both-bad-')
    writeFileSync(join(directory, 'workbook.csv'), 'not,a,valid,header\n')
    writeFileSync(
      join(directory, 'workbook.xlsx'),
      xlsxOf([
        {
          name: 'Sheet1',
          rows: [HEADER.split(','), ['xlsx-row', 'two', '2', '2026-03-01T00:00:00Z']],
        },
      ]),
    )

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }))).code,
    ).toBe('invalid_csv')
  })

  it('prefers workbook.csv when a folder holds both files', async () => {
    const db = freshDatabase()
    const directory = freshDirectory('nexuus-workbook-both-')
    writeFileSync(join(directory, 'workbook.csv'), csv('csv-row,one,1,2026-03-01T00:00:00Z'))
    writeFileSync(
      join(directory, 'workbook.xlsx'),
      xlsxOf([
        {
          name: 'Sheet1',
          rows: [HEADER.split(','), ['xlsx-row', 'two', '2', '2026-03-01T00:00:00Z']],
        },
      ]),
    )

    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    expect((listSnapshots(db, resolve(directory))[0]?.rows[0] as WorkbookRow | undefined)?.id).toBe(
      'csv-row',
    )
  })

  it('throws file_missing when the folder has no workbook.csv', async () => {
    const db = freshDatabase()
    const directory = freshDirectory('nexuus-workbook-empty-')

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }))).code,
    ).toBe('file_missing')
    expect(listSnapshots(db, resolve(directory))).toEqual([])
  })

  it('throws file_missing when the folder itself does not exist', async () => {
    const db = freshDatabase()
    const missing = join(freshDirectory('nexuus-workbook-parent-'), 'nope')

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: missing, now: T0 }))).code,
    ).toBe('file_missing')
  })

  it('throws file_missing when workbook.csv is a directory rather than a file', async () => {
    const db = freshDatabase()
    const directory = freshDirectory('nexuus-workbook-dirfile-')
    mkdirSync(join(directory, 'workbook.csv'))

    await expect(readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })).rejects.toThrow(
      WorkbookDeltaError,
    )
  })

  it('throws invalid_csv for a malformed workbook and stores nothing', async () => {
    const db = freshDatabase()
    const directory = sourceWith('id,text\na,b\n')

    expect(
      (await errorOf(() => readWorkbookDelta({ db, dataSourcePath: directory, now: T0 }))).code,
    ).toBe('invalid_csv')
    expect(listSnapshots(db, resolve(directory))).toEqual([])
  })

  it('keeps existing snapshots and does not prune when the CSV becomes invalid', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    const before = listSnapshots(db, resolve(directory))

    writeWorkbook(directory, csv('a,one,not-a-number,2026-03-01T00:00:00Z'))

    expect(
      (
        await errorOf(() =>
          readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + 100 * HOUR_MS }),
        )
      ).code,
    ).toBe('invalid_csv')
    expect(listSnapshots(db, resolve(directory))).toEqual(before)
  })
})

describe('readWorkbookDelta: first call', () => {
  it('returns no-baseline with an empty delta and stores the first snapshot', async () => {
    const db = freshDatabase()
    const directory = sourceWith(
      csv('a,one,100,2026-03-01T00:00:00Z', 'b,"two, 2",-5,2026-03-01T01:00:00Z'),
    )

    const result = await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    expect(result).toEqual({
      status: 'no-baseline',
      baselineCapturedAt: null,
      windowCovered: false,
      delta: emptyDelta,
    })
    expect(listSnapshots(db, resolve(directory))).toEqual([
      {
        capturedAt: T0,
        rows: [
          r('a', 'one', '100', '2026-03-01T00:00:00Z'),
          r('b', 'two, 2', '-5', '2026-03-01T01:00:00Z'),
        ],
      },
    ])
  })

  it('never reports everything as added on the first call, even for a large workbook', async () => {
    const db = freshDatabase()
    const lines = Array.from(
      { length: 200 },
      (_, i) => `id-${i},row ${i},${i},2026-03-01T00:00:00Z`,
    )

    const directory = sourceWith(csv(...lines))
    const result = await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    expect(result.delta.added).toEqual([])
    expect(listSnapshots(db, resolve(directory))[0]?.rows).toHaveLength(200)
  })

  it('handles a header-only workbook on the first call', async () => {
    const db = freshDatabase()

    const directory = sourceWith(csv())
    const result = await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    expect(result.status).toBe('no-baseline')
    expect(listSnapshots(db, resolve(directory))).toEqual([{ capturedAt: T0, rows: [] }])
  })
})

describe('readWorkbookDelta: later calls', () => {
  it('diffs against the state 24h ago when the window is covered', async () => {
    const db = freshDatabase()
    const directory = sourceWith(
      csv(
        'keep,Keep,1,2026-03-01T00:00:00Z',
        'gone,Gone,2,2026-03-01T00:00:00Z',
        'edit,Before,9007199254740993,2026-03-01T00:00:00Z',
      ),
    )
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    writeWorkbook(
      directory,
      csv(
        'keep,Keep,1,2026-03-01T00:00:00Z',
        'edit,After,9007199254740995,2026-03-04T00:00:00Z',
        'new,"Café ☕",-7,2026-03-04T01:00:00Z',
      ),
    )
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
        added: [r('new', 'Café ☕', '-7', '2026-03-04T01:00:00Z')],
        removed: [r('gone', 'Gone', '2', '2026-03-01T00:00:00Z')],
        changed: [
          {
            before: r('edit', 'Before', '9007199254740993', '2026-03-01T00:00:00Z'),
            after: r('edit', 'After', '9007199254740995', '2026-03-04T00:00:00Z'),
          },
        ],
      },
    })
  })

  it('stores the new state as a snapshot captured at the injected now', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    writeWorkbook(directory, csv('a,two,1,2026-03-01T00:00:00Z'))

    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + 25 * HOUR_MS })

    expect(listSnapshots(db, resolve(directory)).map((s) => s.capturedAt)).toEqual([
      T0,
      T0 + 25 * HOUR_MS,
    ])
    expect(listSnapshots(db, resolve(directory))[1]?.rows).toEqual([
      r('a', 'two', '1', '2026-03-01T00:00:00Z'),
    ])
  })

  it('does not store a new snapshot when the workbook is unchanged', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    const result = await readWorkbookDelta({
      db,
      dataSourcePath: directory,
      now: T0 + 30 * HOUR_MS,
    })

    expect(listSnapshots(db, resolve(directory)).map((s) => s.capturedAt)).toEqual([T0])
    expect(result).toEqual({
      status: 'ok',
      baselineCapturedAt: T0,
      // 30 hours old is beyond the tolerance: honestly not a 24h window.
      windowCovered: false,
      delta: emptyDelta,
    })
  })

  it('uses the oldest snapshot with windowCovered false when called again within 24h', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    writeWorkbook(directory, csv('a,one,1,2026-03-01T00:00:00Z', 'b,two,2,2026-03-03T09:00:00Z'))

    const result = await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + HOUR_MS })

    expect(result).toEqual({
      status: 'ok',
      baselineCapturedAt: T0,
      windowCovered: false,
      delta: {
        added: [r('b', 'two', '2', '2026-03-03T09:00:00Z')],
        removed: [],
        changed: [],
      },
    })
  })

  it('reports an unchanged workbook within 24h as ok with an empty delta', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    expect(await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + HOUR_MS })).toEqual({
      status: 'ok',
      baselineCapturedAt: T0,
      windowCovered: false,
      delta: emptyDelta,
    })
  })

  it('treats a baseline exactly 24h old as covering the window', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    writeWorkbook(directory, csv('a,two,1,2026-03-01T00:00:00Z'))

    const exact = await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + 24 * HOUR_MS })

    expect(exact.windowCovered).toBe(true)
    expect(exact.baselineCapturedAt).toBe(T0)
  })

  it('treats a baseline one ms younger than 24h as not covering the window', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    writeWorkbook(directory, csv('a,two,1,2026-03-01T00:00:00Z'))

    expect(
      (await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + 24 * HOUR_MS - 1 }))
        .windowCovered,
    ).toBe(false)
  })

  it('does not filter by row timestamps: an old updated_at still counts when the text changed', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2020-01-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    writeWorkbook(directory, csv('a,two,1,2020-01-01T00:00:00Z'))

    const result = await readWorkbookDelta({
      db,
      dataSourcePath: directory,
      now: T0 + 48 * HOUR_MS,
    })

    expect(result.delta.changed).toHaveLength(1)
  })

  it('treats an updated_at-only edit as a change', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    writeWorkbook(directory, csv('a,one,1,2026-03-02T00:00:00Z'))

    const result = await readWorkbookDelta({
      db,
      dataSourcePath: directory,
      now: T0 + 48 * HOUR_MS,
    })

    expect(result.delta.changed).toEqual([
      {
        before: r('a', 'one', '1', '2026-03-01T00:00:00Z'),
        after: r('a', 'one', '1', '2026-03-02T00:00:00Z'),
      },
    ])
  })

  it('sorts the delta by id in code-point order', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('seed,s,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    writeWorkbook(
      directory,
      csv(
        'é,x,1,2026-03-01T00:00:00Z',
        'a,x,1,2026-03-01T00:00:00Z',
        '10,x,1,2026-03-01T00:00:00Z',
        'B,x,1,2026-03-01T00:00:00Z',
        '9,x,1,2026-03-01T00:00:00Z',
      ),
    )

    const result = await readWorkbookDelta({
      db,
      dataSourcePath: directory,
      now: T0 + 25 * HOUR_MS,
    })

    expect((result.delta.added as WorkbookRow[]).map((row) => row.id)).toEqual([
      '10',
      '9',
      'B',
      'a',
      'é',
    ])
    expect((result.delta.removed as WorkbookRow[]).map((row) => row.id)).toEqual(['seed'])
  })

  it('reads the workbook fresh on every call (no caching of file contents)', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })
    writeWorkbook(directory, csv('a,one,1,2026-03-01T00:00:00Z', 'b,two,2,2026-03-01T00:00:00Z'))
    const second = await readWorkbookDelta({
      db,
      dataSourcePath: directory,
      now: T0 + 25 * HOUR_MS,
    })
    writeWorkbook(directory, csv('a,one,1,2026-03-01T00:00:00Z'))

    const third = await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + 26 * HOUR_MS })

    expect((second.delta.added as WorkbookRow[]).map((row) => row.id)).toEqual(['b'])
    expect(third.delta.added).toEqual([])
    expect(third.delta.removed).toEqual([])
  })
})

describe('readWorkbookDelta: retention', () => {
  it('prunes snapshots older than the baseline for now after capturing', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,v0,1,2026-03-01T00:00:00Z'))
    const steps: [number, string][] = [
      [T0, 'v0'],
      [T0 + 30 * HOUR_MS, 'v1'],
      [T0 + 60 * HOUR_MS, 'v2'],
    ]
    for (const [now, text] of steps) {
      writeWorkbook(directory, csv(`a,${text},1,2026-03-01T00:00:00Z`))
      await readWorkbookDelta({ db, dataSourcePath: directory, now })
    }
    // The call at T0 + 60h already pruned T0 (the baseline for it was the T0 + 30h snapshot).
    expect(listSnapshots(db, resolve(directory)).map((s) => s.capturedAt)).toEqual([
      T0 + 30 * HOUR_MS,
      T0 + 60 * HOUR_MS,
    ])

    writeWorkbook(directory, csv('a,v3,1,2026-03-01T00:00:00Z'))
    const now = T0 + 100 * HOUR_MS
    const result = await readWorkbookDelta({ db, dataSourcePath: directory, now })

    // Baseline for `now` is the newest snapshot <= now - 24h = T0 + 76h, i.e. the one at T0 + 60h.
    expect(result.baselineCapturedAt).toBe(T0 + 60 * HOUR_MS)
    // Baseline is 40 hours old at `now`: beyond tolerance, not covered.
    expect(result.windowCovered).toBe(false)
    expect(result.delta.changed).toEqual([
      {
        before: r('a', 'v2', '1', '2026-03-01T00:00:00Z'),
        after: r('a', 'v3', '1', '2026-03-01T00:00:00Z'),
      },
    ])
    expect(listSnapshots(db, resolve(directory)).map((s) => s.capturedAt)).toEqual([
      T0 + 60 * HOUR_MS,
      now,
    ])
  })

  it('never prunes away the only snapshot', async () => {
    const db = freshDatabase()
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 })

    await readWorkbookDelta({ db, dataSourcePath: directory, now: T0 + 500 * 24 * HOUR_MS })

    expect(listSnapshots(db, resolve(directory)).map((s) => s.capturedAt)).toEqual([T0])
  })

  it('computes the same delta across a DST change because it uses epoch milliseconds', async () => {
    const db = freshDatabase()
    const springForwardEve = Date.UTC(2026, 2, 7, 12, 0, 0)
    const directory = sourceWith(csv('a,one,1,2026-03-01T00:00:00Z'))
    await readWorkbookDelta({ db, dataSourcePath: directory, now: springForwardEve })
    writeWorkbook(directory, csv('a,two,1,2026-03-01T00:00:00Z'))

    // Exactly 24h of epoch time later is 23h or 25h of wall-clock time in a DST zone.
    const result = await readWorkbookDelta({
      db,
      dataSourcePath: directory,
      now: springForwardEve + 24 * HOUR_MS,
    })

    expect(result.windowCovered).toBe(true)
    expect(result.baselineCapturedAt).toBe(springForwardEve)
    expect(result.delta.changed).toHaveLength(1)
  })
})
