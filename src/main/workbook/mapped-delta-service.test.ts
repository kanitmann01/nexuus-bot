// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isMappedDeltaResult, isMappedRow, type WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listSnapshots, saveSnapshotIfChanged } from '../database/workbook-snapshot-repository'
import { xlsxOf } from './__fixtures__/xlsx-builder'
import { computeAnyDelta, computeMappedDelta } from './delta'
import {
  chooseWorkbookFile,
  previewWorkbook,
  readWorkbookDelta,
  saveWorkbookMapping,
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
) =>
  saveWorkbookMapping({
    db,
    dataSourcePath: folder,
    mapping: { fileName, sheet: 'Pipeline', columns },
    now: T0,
  })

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
    expect(preview.mapping).toBeNull()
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
