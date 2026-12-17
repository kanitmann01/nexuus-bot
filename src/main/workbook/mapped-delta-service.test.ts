// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isMappedDeltaResult, isMappedRow, type WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listSnapshots, saveSnapshotIfChanged } from '../database/workbook-snapshot-repository'
import { xlsxOf, zipOf } from './__fixtures__/xlsx-builder'
import { computeAnyDelta, computeMappedDelta, mappedRowKey } from './delta'
import {
  chooseWorkbookFile,
  estimateSnapshotBytes,
  MAX_SNAPSHOT_BYTES,
  previewWorkbook,
  readWorkbookDelta,
  saveWorkbookMapping,
  WorkbookDeltaError,
} from './workbook-delta-service'

const HOUR_MS = 3_600_000
const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HEADER = ['Deal', 'Region', 'Stage', 'Amount', 'Close date', 'Notes']

type SalesRow = [string, string, string, string | number, string, string]

const salesFile = (rows: SalesRow[]): Buffer =>
  xlsxOf([{ name: 'Pipeline', rows: [HEADER, ...rows] }])

const V1: SalesRow[] = [
  ['Acme', 'EU', 'Open', 12000, '2026-03-03', 'first'],
  ['Beta', 'US', 'Won', 9000, '2026-04-01', 'second'],
]
const V2: SalesRow[] = [
  ['Acme', 'EU', 'Negotiation', 15500, '2026-03-03', 'first'],
  ['Beta', 'US', 'Won', 9000, '2026-04-01', 'second'],
  ['Beta', 'US', 'Won', 9000, '2026-04-01', 'duplicate counts'],
]

const COLUMNS = {
  deal: 'Deal',
  region: 'Region',
  stage: 'Stage',
  amount: 'Amount',
  close: 'Close date',
}

const directories: string[] = []
const handles: DatabaseHandle[] = []
const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  directories.push(directory)
  return directory
}
const freshDatabase = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory('nexuus-mapped-db-'))
  handles.push(handle)
  return handle
}
const sourceWith = (name: string, data: Buffer): string => {
  const directory = freshDirectory('nexuus-mapped-source-')
  writeFileSync(join(directory, name), data)
  return directory
}
const writeSales = (directory: string, name: string, data: Buffer): void => {
  writeFileSync(join(directory, name), data)
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const saveMapping = async (
  db: DatabaseHandle,
  folder: string,
  fileName = 'sales.xlsx',
  columns = COLUMNS,
) => {
  // The picker runs first, as in the app: save only accepts a picked name.
  chooseWorkbookFile({ db, dataSourcePath: folder, filePath: join(folder, fileName), now: T0 })
  return saveWorkbookMapping({
    db,
    dataSourcePath: folder,
    mapping: { fileName, sheet: 'Pipeline', columns },
    now: T0,
  })
}

describe('mapped mode through the delta service', () => {
  it('reads a sales workbook with no id column after mapping', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    expect(await saveMapping(db, folder)).toEqual({ ok: true })

    const first = await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
    expect(first).toMatchObject({ mode: 'mapped', status: 'no-baseline' })
    const snapshots = listSnapshots(db, resolve(folder))
    expect(snapshots).toHaveLength(1)
    const row = snapshots[0]?.rows[0]
    expect(row && isMappedRow(row) ? row.deal.display : null).toBe('Acme')
    expect(row && isMappedRow(row) ? row.amount.canonical : null).toBe('12000')
  })

  it('shows an edited amount on the same deal and close as one changed row', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    await saveMapping(db, folder)
    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })

    writeSales(folder, 'sales.xlsx', salesFile(V2))
    const result = await readWorkbookDelta({
      db,
      dataSourcePath: folder,
      now: T0 + 25 * HOUR_MS,
      readOnly: true,
    })
    expect(isMappedDeltaResult(result)).toBe(true)
    if (!isMappedDeltaResult(result)) return
    expect(result.status).toBe('ok')
    expect(result.delta.added).toHaveLength(1)
    expect(result.delta.added[0]?.deal.display).toBe('Beta')
    expect(result.delta.removed).toHaveLength(0)
    expect(result.delta.changed).toHaveLength(1)
    expect(result.delta.changed[0]?.before.amount.display).toBe('12000')
    expect(result.delta.changed[0]?.after.amount.display).toBe('15500')
  })

  it('preserves duplicate rows in the multiset delta', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    await saveMapping(db, folder)
    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
    // The duplicate Beta row is added twice in V2 style but one copy already existed:
    // removing the extra Beta copy again must show exactly one removed row.
    writeSales(folder, 'sales.xlsx', salesFile(V2))
    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 + 25 * HOUR_MS })
    writeSales(folder, 'sales.xlsx', salesFile(V1))
    const result = await readWorkbookDelta({
      db,
      dataSourcePath: folder,
      now: T0 + 26 * HOUR_MS,
      readOnly: true,
    })
    expect(isMappedDeltaResult(result)).toBe(true)
    if (!isMappedDeltaResult(result)) return
    // Baseline is the oldest snapshot (V1), so back at V1 the delta is empty.
    expect(result.delta).toEqual({ added: [], removed: [], changed: [] })
  })

  it('pairs one removed and one added with the same deal and close only', () => {
    const cell = (display: string) => ({ display, canonical: display })
    const base = {
      deal: cell('Acme'),
      region: cell('EU'),
      stage: cell('Open'),
      amount: cell('100'),
      close: cell('2026-03-03'),
    }
    const edited = { ...base, amount: cell('200') }
    const otherClose = { ...base, amount: cell('300'), close: cell('2026-05-01') }
    const delta = computeMappedDelta([base], [edited, otherClose])
    expect(delta.changed).toEqual([{ before: base, after: edited }])
    expect(delta.added).toEqual([otherClose])
    expect(delta.removed).toEqual([])
  })
})

describe('mapping refusals and baseline clearing (negative controls)', () => {
  it('refuses a text amount column and persists nothing', async () => {
    const db = freshDatabase()
    const folder = sourceWith(
      'sales.xlsx',
      salesFile([['Acme', 'EU', 'Open', 'about twelve thousand', '2026-03-03', 'x']]),
    )
    const saved = await saveMapping(db, folder)
    expect(saved.ok).toBe(false)
    if (saved.ok) return
    expect(saved.reason).toContain('amount column "Amount"')
    expect(saved.reason).toContain('text where a number belongs')
    // Persisted nothing: no mapping, no snapshot, and a read refuses in legacy mode.
    expect(listSnapshots(db, resolve(folder))).toEqual([])
    const preview = await previewWorkbook({ db, dataSourcePath: folder })
    expect(preview.mapping?.columns).toBeNull()
  })

  it('names the missing role column and persists nothing', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    const saved = await saveMapping(db, folder, 'sales.xlsx', { ...COLUMNS, region: 'Territory' })
    expect(saved).toEqual({
      ok: false,
      reason: 'The mapped region column ("Territory") is not on the sheet.',
    })
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  })

  it('clears the baseline when the mapping changes', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    await saveMapping(db, folder)
    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
    expect(listSnapshots(db, resolve(folder))).toHaveLength(1)

    const changed = await saveWorkbookMapping({
      db,
      dataSourcePath: folder,
      mapping: {
        fileName: 'sales.xlsx',
        sheet: 'Pipeline',
        columns: { ...COLUMNS, close: 'Notes' },
      },
      now: T0 + HOUR_MS,
    })
    // Re-mapping close onto the text Notes column still validates (amount is fine),
    // and the old baseline is gone before the next capture.
    expect(changed.ok).toBe(true)
    expect(listSnapshots(db, resolve(folder))).toEqual([])

    const next = await readWorkbookDelta({
      db,
      dataSourcePath: folder,
      now: T0 + 2 * HOUR_MS,
      readOnly: true,
    })
    expect(next).toMatchObject({ mode: 'mapped', status: 'no-baseline' })
  })

  it('clears the baseline when the source file changes', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    await saveMapping(db, folder)
    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
    expect(listSnapshots(db, resolve(folder))).toHaveLength(1)

    writeSales(folder, 'other.xlsx', salesFile(V1))
    chooseWorkbookFile({
      db,
      dataSourcePath: folder,
      filePath: join(folder, 'other.xlsx'),
      now: T0 + HOUR_MS,
    })
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  })

  it('preview never captures a snapshot', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    await saveMapping(db, folder)

    const preview = await previewWorkbook({ db, dataSourcePath: folder })
    expect(preview.columns).toEqual(HEADER)
    expect(preview.rows).toHaveLength(2)
    expect(listSnapshots(db, resolve(folder))).toEqual([])

    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
    expect(listSnapshots(db, resolve(folder))).toHaveLength(1)
    await previewWorkbook({ db, dataSourcePath: folder })
    expect(listSnapshots(db, resolve(folder))).toHaveLength(1)
  })

  it('bounds the preview to 50 rows by 12 columns', async () => {
    const db = freshDatabase()
    const many: SalesRow[] = Array.from({ length: 60 }, (_, i) => [
      `Deal ${i}`,
      'EU',
      'Open',
      100 + i,
      '2026-03-03',
      `overflow ${i}`,
    ])
    const folder = sourceWith('sales.xlsx', salesFile(many))
    await saveMapping(db, folder)
    const preview = await previewWorkbook({ db, dataSourcePath: folder })
    expect(preview.rows).toHaveLength(50)
    expect(preview.rows[0]).toHaveLength(6)
  })
})

describe('renderer boundary and legacy snapshots', () => {
  it('shows the renderer the file name only, never the folder path', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    await saveMapping(db, folder)
    const preview = await previewWorkbook({ db, dataSourcePath: folder })
    expect(preview.fileName).toBe('sales.xlsx')
    expect(preview.mapping?.fileName).toBe('sales.xlsx')
    expect(JSON.stringify(preview)).not.toContain(resolve(folder))
  })

  it('reads a chosen file outside the data folder by name in the preview', async () => {
    const db = freshDatabase()
    const folder = freshDirectory('nexuus-mapped-folder-')
    mkdirSync(folder, { recursive: true })
    const elsewhere = freshDirectory('nexuus-mapped-elsewhere-')
    const filePath = join(elsewhere, 'Pipeline export.xlsx')
    writeFileSync(filePath, salesFile(V1))

    chooseWorkbookFile({ db, dataSourcePath: folder, filePath, now: T0 })
    const preview = await previewWorkbook({ db, dataSourcePath: folder })
    expect(preview.fileName).toBe('Pipeline export.xlsx')
    expect(preview.columns).toEqual(HEADER)
    expect(JSON.stringify(preview)).not.toContain(resolve(elsewhere))
  })

  it('still parses old four-column snapshots and reads them in legacy mode', async () => {
    const db = freshDatabase()
    const folder = sourceWith(
      'workbook.csv',
      Buffer.from(
        'id,text,amount_cents,updated_at\ninv-a,Keep row,1000,2026-03-01T00:00:00Z\n',
        'utf8',
      ),
    )
    const legacy: WorkbookRow[] = [
      { id: 'inv-a', text: 'Keep row', amountCents: '1000', updatedAt: '2026-03-01T00:00:00Z' },
    ]
    expect(saveSnapshotIfChanged(db, T0, legacy, resolve(folder))).toBe(true)
    const stored = listSnapshots(db, resolve(folder))
    expect(stored[0]?.rows).toEqual(legacy)

    const result = await readWorkbookDelta({
      db,
      dataSourcePath: folder,
      now: T0 + 25 * HOUR_MS,
      readOnly: true,
    })
    expect(result).not.toHaveProperty('mode')
    expect(result.status).toBe('ok')
  })
})

describe('computeAnyDelta across modes', () => {
  it('never compares equal across a mode switch', () => {
    const legacy: WorkbookRow[] = [
      { id: 'a', text: 'x', amountCents: '100', updatedAt: '2026-03-01T00:00:00Z' },
    ]
    const delta = computeAnyDelta(legacy, [])
    expect(delta.removed).toEqual(legacy)
    const cell = (display: string) => ({ display, canonical: display })
    const mapped = [
      {
        deal: cell('Acme'),
        region: cell('EU'),
        stage: cell('Open'),
        amount: cell('100'),
        close: cell('2026-03-03'),
      },
    ]
    const mixed = computeAnyDelta(legacy, mapped)
    expect(mixed.added).toEqual(mapped)
    expect(mixed.removed).toEqual(legacy)
    expect(computeAnyDelta([], mapped).added).toEqual(mapped)
    expect(computeAnyDelta(mapped, mapped)).toEqual({ added: [], removed: [], changed: [] })
  })
})

describe('pairing at scale', () => {
  const cell = (display: string) => ({ display, canonical: display })
  const row = (amount: string) => ({
    deal: cell('Acme'),
    region: cell('EU'),
    stage: cell('Open'),
    amount: cell(amount),
    close: cell('2026-03-03'),
  })

  it('pairs a large duplicate group correctly in one pass', () => {
    const baseline = Array.from({ length: 5000 }, () => row('100'))
    const current = Array.from({ length: 5000 }, (_, i) => row(i === 4999 ? '200' : '100'))
    const delta = computeMappedDelta(baseline, current)
    expect(delta.changed).toHaveLength(1)
    expect(delta.changed[0]?.before.amount.display).toBe('100')
    expect(delta.changed[0]?.after.amount.display).toBe('200')
    expect(delta.added).toHaveLength(0)
    expect(delta.removed).toHaveLength(0)
  })

  it('falls back to raw added/removed over the pairing cap, never pairing', () => {
    const baseline = Array.from({ length: 60_000 }, () => row('100'))
    const current = Array.from({ length: 60_000 }, () => row('200'))
    const delta = computeMappedDelta(baseline, current)
    expect(delta.changed).toHaveLength(0)
    expect(delta.added).toHaveLength(60_000)
    expect(delta.removed).toHaveLength(60_000)
  })
})

describe('capture race, snapshot cap, and filename guard (negative controls)', () => {
  it('withholds old rows from inspection after a mapped file changes', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    await saveMapping(db, folder)
    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
    const before = listSnapshots(db, resolve(folder))
    writeSales(folder, 'sales.xlsx', salesFile(V2))
    await expect(
      readWorkbookDelta({
        db,
        dataSourcePath: folder,
        now: T0 + HOUR_MS,
        readOnly: true,
        afterRowsRead: () => writeSales(folder, 'sales.xlsx', salesFile(V1)),
      }),
    ).rejects.toMatchObject({ code: 'source_changed' })
    expect(listSnapshots(db, resolve(folder))).toEqual(before)
  })

  it('refuses an inspection instead of mixing the previous mapping with a newly saved one', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    await saveMapping(db, folder)
    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
    await expect(
      readWorkbookDelta({
        db,
        dataSourcePath: folder,
        now: T0 + HOUR_MS,
        readOnly: true,
        afterRowsRead: async () => {
          await saveWorkbookMapping({
            db,
            dataSourcePath: folder,
            mapping: { fileName: 'sales.xlsx', sheet: null, columns: COLUMNS },
            now: T0 + HOUR_MS,
          })
        },
      }),
    ).rejects.toMatchObject({ code: 'source_changed' })
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  })

  it('inserts nothing when the mapping changes between row read and capture', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    await saveMapping(db, folder)

    const raced = await readWorkbookDelta({
      db,
      dataSourcePath: folder,
      now: T0,
      afterRowsRead: async () => {
        // A mapping saved in the gap (different sheet choice) clears snapshots;
        // the capture must notice and insert nothing under the old rules.
        await saveWorkbookMapping({
          db,
          dataSourcePath: folder,
          mapping: { fileName: 'sales.xlsx', sheet: null, columns: COLUMNS },
          now: T0 + HOUR_MS,
        })
      },
    })
    expect(raced).toMatchObject({ mode: 'mapped', status: 'no-baseline' })
    expect(listSnapshots(db, resolve(folder))).toEqual([])

    // The next read is honest under the new mapping: fresh baseline, no delta.
    const next = await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 + 2 * HOUR_MS })
    expect(next).toMatchObject({ mode: 'mapped', status: 'no-baseline' })
    expect(listSnapshots(db, resolve(folder))).toHaveLength(1)
  })

  it('refuses a snapshot over the row cap plainly', async () => {
    const db = freshDatabase()
    const many: SalesRow[] = Array.from({ length: 100_001 }, (_, i) => [
      `Deal ${i}`,
      'EU',
      'Open',
      100,
      '2026-03-03',
      'x',
    ])
    const folder = freshDirectory('nexuus-mapped-cap-')
    writeFileSync(
      join(folder, 'sales.csv'),
      ['Deal,Region,Stage,Amount,Close date', ...many.map((r) => r.slice(0, 5).join(',')), ''].join(
        '\n',
      ),
    )
    await saveMapping(db, folder, 'sales.csv', COLUMNS)
    const error = await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 }).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    expect((error as { code: string }).code).toBe('file_too_large')
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  })

  it('refuses a renderer-named arbitrary basename that was never picked', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    const saved = await saveWorkbookMapping({
      db,
      dataSourcePath: folder,
      mapping: { fileName: 'sales.xlsx', sheet: 'Pipeline', columns: COLUMNS },
      now: T0,
    })
    // Guard strengthening vs the first PR version: arbitrary basenames are
    // refused; only the picker-stored file or workbook.csv/workbook.xlsx pass.
    expect(saved).toEqual({
      ok: false,
      reason: 'No workbook file named "sales.xlsx" is chosen. Choose the file first.',
    })
  })

  it('still accepts the fallback workbook.csv name in the folder', async () => {
    const db = freshDatabase()
    const folder = freshDirectory('nexuus-mapped-fallback-')
    writeFileSync(
      join(folder, 'workbook.csv'),
      'Deal,Region,Stage,Amount,Close date\nAcme,EU,Open,12000,2026-03-03\n',
    )
    const saved = await saveMapping(db, folder, 'workbook.csv', COLUMNS)
    expect(saved.ok).toBe(true)
  })

  it('falls through a directory named workbook.csv to workbook.xlsx', async () => {
    const db = freshDatabase()
    const folder = freshDirectory('nexuus-mapped-dir-')
    mkdirSync(join(folder, 'workbook.csv'))
    writeFileSync(
      join(folder, 'workbook.xlsx'),
      xlsxOf([
        {
          name: 'Sheet1',
          rows: [
            ['id', 'text', 'amount_cents', 'updated_at'],
            ['a', 'one', '100', '2026-03-01T00:00:00Z'],
          ],
        },
      ]),
    )
    const result = await readWorkbookDelta({
      db,
      dataSourcePath: folder,
      now: T0,
      readOnly: true,
    })
    expect(result.status).toBe('no-baseline')
  })

  it('truncates preview cells over the preview cap with a visible ellipsis', async () => {
    const db = freshDatabase()
    const folder = sourceWith(
      'sales.xlsx',
      salesFile([['Acme', 'EU', 'Open', 12000, '2026-03-03', 'x'.repeat(600)]]),
    )
    chooseWorkbookFile({
      db,
      dataSourcePath: folder,
      filePath: join(folder, 'sales.xlsx'),
      now: T0,
    })
    const preview = await previewWorkbook({ db, dataSourcePath: folder })
    const note = preview.rows[0]?.[5] ?? ''
    expect(note.length).toBe(513)
    expect(note.endsWith('…')).toBe(true)
  })

  it('refuses a mapped read whose cell exceeds the mapped cap', async () => {
    const db = freshDatabase()
    const folder = sourceWith(
      'sales.xlsx',
      salesFile([['x'.repeat(4097), 'EU', 'Open', 12000, '2026-03-03', 'n']]),
    )
    // Refused at save (the same check runs on every read): no mapping is stored.
    const saved = await saveMapping(db, folder)
    expect(saved.ok).toBe(false)
    if (!saved.ok) expect(saved.reason).toContain('too long to read safely')
  })

  it('classifies a corrupt workbook preview as invalid, not internal', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', Buffer.from('not a zip'))
    chooseWorkbookFile({
      db,
      dataSourcePath: folder,
      filePath: join(folder, 'sales.xlsx'),
      now: T0,
    })
    const error = await previewWorkbook({ db, dataSourcePath: folder }).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    expect((error as { code: string }).code).toBe('invalid_csv')
  })
})

describe('snapshot size estimator (negative controls)', () => {
  it('refuses amplified rows by estimate, without stringifying them', () => {
    const long = 'x'.repeat(4096)
    const cell = (display: string) => ({ display, canonical: display })
    // 100,000 distinct row objects sharing one long string reference: the old
    // length check would JSON.stringify roughly 4 GB here. The estimator
    // walks lengths only and stops as soon as the bound trips.
    const rows = Array.from({ length: 100_000 }, () => ({
      deal: cell(long),
      region: cell('EU'),
      stage: cell('Open'),
      amount: cell('12000'),
      close: cell('2026-03-03'),
    }))
    expect(estimateSnapshotBytes(rows)).toBeGreaterThan(MAX_SNAPSHOT_BYTES)
  })

  it('stays a conservative upper bound over the actual JSON for normal rows', () => {
    const cell = (display: string) => ({ display, canonical: display })
    const quote = String.fromCharCode(34)
    const backslash = String.fromCharCode(92)
    const newline = String.fromCharCode(10)
    const rows = [
      {
        deal: cell(`Ac${quote}me${backslash}`),
        region: cell(`EU${newline}`),
        stage: cell('Open'),
        amount: cell('12000'),
        close: cell('2026-03-03'),
      },
      {
        id: 'inv-a',
        text: 'tab text',
        amountCents: '-4550',
        updatedAt: '2026-03-01T00:00:00Z',
      },
    ]
    expect(estimateSnapshotBytes(rows)).toBeGreaterThanOrEqual(JSON.stringify(rows).length)
    expect(estimateSnapshotBytes(rows)).toBeLessThan(MAX_SNAPSHOT_BYTES)
  })

  it('refuses an amplified capture plainly, never a RangeError', async () => {
    const db = freshDatabase()
    const long = 'y'.repeat(4096)
    const rows: SalesRow[] = Array.from({ length: 20_000 }, () => [
      long,
      'EU',
      'Open',
      12000,
      '2026-03-03',
      'n',
    ])
    const folder = sourceWith('sales.xlsx', salesFile(rows))
    await saveMapping(db, folder)
    const error = await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 }).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    expect((error as WorkbookDeltaError).code).toBe('file_too_large')
    expect(error).not.toBeInstanceOf(RangeError)
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  }, 60000)

  it('separates rows that differ only across a NUL boundary', () => {
    const cell = (display: string) => ({ display, canonical: display })
    const nul = String.fromCharCode(0)
    const a = {
      deal: cell('ab'),
      region: cell('c'),
      stage: cell('Open'),
      amount: cell('100'),
      close: cell('2026-03-03'),
    }
    const b = {
      deal: cell('a'),
      region: cell(`b${nul}c`),
      stage: cell('Open'),
      amount: cell('100'),
      close: cell('2026-03-03'),
    }
    expect(mappedRowKey(a)).not.toBe(mappedRowKey(b))
    // Under the old NUL-joined key these rows compared equal (empty delta);
    // now the change is visible as one removed plus one added.
    const delta = computeMappedDelta([a], [b])
    expect(delta.changed).toHaveLength(0)
    expect(delta.added).toHaveLength(1)
    expect(delta.removed).toHaveLength(1)
  })
})

describe('snapshot estimator byte bound (negative controls)', () => {
  const cell = (display: string) => ({ display, canonical: display })

  it('bounds lone surrogates at their escaped width, in chars and bytes', () => {
    // Negative control by construction: the previous counter charged 1 per
    // code unit, so this row estimated far below both actual measures and
    // the byte cap could be exceeded ~8x in stored JSON before refusing.
    const lone = String.fromCodePoint(0xd800).repeat(100)
    const rows = [
      {
        deal: cell(lone),
        region: cell('EU'),
        stage: cell('Open'),
        amount: cell('12000'),
        close: cell('2026-03-03'),
      },
      {
        deal: cell('emoji \u{1F600} pair'),
        region: cell('EU'),
        stage: cell('Open'),
        amount: cell('12000'),
        close: cell('2026-03-03'),
      },
    ]
    const json = JSON.stringify(rows)
    const estimate = estimateSnapshotBytes(rows)
    expect(estimate).toBeGreaterThanOrEqual(json.length)
    expect(estimate).toBeGreaterThanOrEqual(Buffer.byteLength(json, 'utf8'))
  })

  it('refuses an amplified surrogate capture by estimate, not by stringify', async () => {
    const db = freshDatabase()
    // One shared string of 4096 lone-surrogate entities (&#xD800;), referenced
    // by 4000 rows. Cell length is exactly at the 4096 mapped cap, so the
    // read itself is legitimate; only the snapshot needs refusing. The old
    // counter charged 1 per unit (~33MB estimate, under cap) and then
    // stringified hundreds of MB of \ud800 escapes.
    const entities = '&#xD800;'.repeat(4096)
    const header =
      '<row r="1">' +
      ['Deal', 'Region', 'Stage', 'Amount', 'Close date']
        .map((name, i) => `<c r="${'ABCDE'[i]}1" t="inlineStr"><is><t>${name}</t></is></c>`)
        .join('') +
      '</row>'
    const dataRow = (n: number): string =>
      `<row r="${n}">` +
      `<c r="A${n}" t="s"><v>0</v></c>` +
      `<c r="B${n}" t="inlineStr"><is><t>EU</t></is></c>` +
      `<c r="C${n}" t="inlineStr"><is><t>Open</t></is></c>` +
      `<c r="D${n}"><v>12000</v></c>` +
      `<c r="E${n}" t="inlineStr"><is><t>2026-03-03</t></is></c>` +
      '</row>'
    const sheet =
      '<worksheet><sheetData>' +
      header +
      Array.from({ length: 4000 }, (_, i) => dataRow(i + 2)).join('') +
      '</sheetData></worksheet>'
    const data = zipOf([
      { name: 'xl/worksheets/sheet1.xml', content: sheet },
      {
        name: 'xl/sharedStrings.xml',
        content: `<sst><si><t>${entities}</t></si></sst>`,
      },
      {
        name: 'xl/workbook.xml',
        content:
          '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Pipeline" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content:
          '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
    ])
    const folder = sourceWith('sales.xlsx', data)
    await saveMapping(db, folder)
    const error = await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 }).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    expect((error as WorkbookDeltaError).code).toBe('file_too_large')
    expect(error).not.toBeInstanceOf(RangeError)
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  }, 60000)
})

describe('mapping repair after an upgrade or a workbook edit', () => {
  it('ignores note-only rows from old snapshots without mutating or recapturing them', async () => {
    const db = freshDatabase()
    const folder = sourceWith(
      'sales.xlsx',
      salesFile([...V1, ['', '', '', '', '', 'Note outside the mapping']]),
    )
    expect(await saveMapping(db, folder)).toEqual({ ok: true })
    // Seed the pre-upgrade shape, including a row whose only populated
    // field was Notes. Do not construct the old row through the new reader.
    const cell = (value: string | number) => ({ display: String(value), canonical: String(value) })
    const old = [...V1, [' ', '', '', '', '', 'Note outside the mapping'] as SalesRow].map(
      ([deal, region, stage, amount, close]) => ({
        deal: cell(deal),
        region: cell(region),
        stage: cell(stage),
        amount: cell(amount),
        close: cell(close),
      }),
    )
    expect(saveSnapshotIfChanged(db, T0, old, resolve(folder))).toBe(true)
    const before = listSnapshots(db, resolve(folder))
    expect(before[0]?.rows).toHaveLength(3)
    for (const readOnly of [true, false]) {
      const result = await readWorkbookDelta({
        db,
        dataSourcePath: folder,
        now: T0 + 24 * HOUR_MS,
        readOnly,
      })
      expect(result).toMatchObject({
        status: 'ok',
        baselineCapturedAt: T0,
        delta: { added: [], removed: [], changed: [] },
      })
      expect(listSnapshots(db, resolve(folder))).toEqual(before)
    }
    writeSales(folder, 'sales.xlsx', salesFile(V2))
    const edited = await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 + 25 * HOUR_MS })
    expect(edited.delta.removed).toEqual([])
    expect(edited.delta.changed).toHaveLength(1)
    expect(edited.delta.added).toHaveLength(1)
  })

  it('offers a valid replacement sheet only in preview if the saved tab was renamed', async () => {
    const db = freshDatabase()
    const folder = sourceWith('sales.xlsx', salesFile(V1))
    expect(await saveMapping(db, folder)).toEqual({ ok: true })
    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
    const before = listSnapshots(db, resolve(folder))
    writeSales(folder, 'sales.xlsx', xlsxOf([{ name: 'New sales', rows: [HEADER, ...V2] }]))
    expect(await previewWorkbook({ db, dataSourcePath: folder })).toMatchObject({
      sheet: 'New sales',
      sheets: ['New sales'],
      mapping: { sheet: 'Pipeline', columns: COLUMNS },
    })
    await expect(
      previewWorkbook({ db, dataSourcePath: folder, sheet: 'Missing' }),
    ).rejects.toMatchObject({
      code: 'mapping_invalid',
    })
    await expect(
      readWorkbookDelta({ db, dataSourcePath: folder, now: T0 + HOUR_MS }),
    ).rejects.toMatchObject({
      code: 'mapping_invalid',
    })
    expect(listSnapshots(db, resolve(folder))).toEqual(before)
    const repaired = await saveWorkbookMapping({
      db,
      dataSourcePath: folder,
      now: T0 + HOUR_MS,
      mapping: { fileName: 'sales.xlsx', sheet: 'New sales', columns: COLUMNS },
    })
    expect(repaired).toEqual({ ok: true })
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  })
})
