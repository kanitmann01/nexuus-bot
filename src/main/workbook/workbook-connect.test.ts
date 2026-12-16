// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import * as settingsRepo from '../database/settings-repository'
import { listSnapshots } from '../database/workbook-snapshot-repository'
import { xlsxOf } from './__fixtures__/xlsx-builder'
import { createWorkbookConnectApi } from './workbook-connect'
import { readWorkbookDelta, WorkbookDeltaError } from './workbook-delta-service'
import { getWorkbookMapping } from './workbook-mapping'

const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HEADER = ['Deal', 'Region', 'Stage', 'Amount', 'Close date']

const directories: string[] = []
const handles: DatabaseHandle[] = []
const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  directories.push(directory)
  return directory
}
const freshDatabase = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory('nexuus-connect-db-'))
  handles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const salesXlsx = (): Buffer =>
  xlsxOf([
    {
      name: 'Pipeline',
      rows: [HEADER, ['Acme', 'EU', 'Open', 12000, '2026-03-03']],
    },
  ])

const setup = (picked: string | null, folder: string | null) => {
  const db = freshDatabase()
  const pickFile = vi.fn(async () => picked)
  const api = createWorkbookConnectApi({
    database: db,
    dataSourcePath: () => folder,
    pickFile,
    now: () => T0,
  })
  return { db, api, pickFile }
}

describe('createWorkbookConnectApi', () => {
  it('reports a cancelled dialog as unchanged and stores nothing', async () => {
    const folder = freshDirectory('nexuus-connect-folder-')
    const { db, api } = setup(null, folder)

    expect(await api.pickFile()).toEqual({ changed: false })
    expect(getWorkbookMapping(db, folder)).toBeNull()
  })

  it('stores the chosen file path main-side and previews it by name only', async () => {
    const folder = freshDirectory('nexuus-connect-folder-')
    const elsewhere = freshDirectory('nexuus-connect-elsewhere-')
    const picked = join(elsewhere, 'sales.xlsx')
    writeFileSync(picked, salesXlsx())
    const { db, api } = setup(picked, folder)

    const result = await api.pickFile()
    expect(result.changed).toBe(true)
    if (!result.changed) return
    expect(result.preview.fileName).toBe('sales.xlsx')
    expect(result.preview.columns).toEqual(HEADER)
    expect(JSON.stringify(result.preview)).not.toContain(resolve(elsewhere))
    expect(getWorkbookMapping(db, folder)?.filePath).toBe(resolve(picked))
    // The preview captured no snapshot.
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  })

  // Negative control: a file that is not a workbook persists nothing.
  it('refuses a picked file that does not parse and stores nothing', async () => {
    const folder = freshDirectory('nexuus-connect-folder-')
    const junk = join(folder, 'junk.xlsx')
    writeFileSync(junk, 'not a zip at all')
    const { db, api } = setup(junk, folder)

    const error = await api.pickFile().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    expect((error as WorkbookDeltaError).code).toBe('invalid_csv')
    expect(getWorkbookMapping(db, folder)).toBeNull()
  })

  it('refuses a picked file with an unsupported suffix', async () => {
    const folder = freshDirectory('nexuus-connect-folder-')
    const picked = join(folder, 'notes.txt')
    writeFileSync(picked, 'hello')
    const { db, api } = setup(picked, folder)

    const error = await api.pickFile().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    expect((error as WorkbookDeltaError).code).toBe('mapping_invalid')
    expect(getWorkbookMapping(db, folder)).toBeNull()
  })

  it('refuses a pick when no data source is set', async () => {
    const folder = freshDirectory('nexuus-connect-folder-')
    const picked = join(folder, 'sales.xlsx')
    writeFileSync(picked, salesXlsx())
    const { api } = setup(picked, null)

    const error = await api.pickFile().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    expect((error as WorkbookDeltaError).code).toBe('no_data_source')
  })

  it('passes a mapping refusal reason back without saving', async () => {
    const folder = freshDirectory('nexuus-connect-folder-')
    const picked = join(folder, 'sales.xlsx')
    writeFileSync(picked, salesXlsx())
    const { db, api } = setup(picked, folder)
    await api.pickFile()

    const saved = await api.setMapping({
      fileName: 'sales.xlsx',
      sheet: 'Pipeline',
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Territory value',
        close: 'Close date',
      },
    })
    expect(saved.ok).toBe(false)
    if (saved.ok) return
    expect(saved.reason).toContain('mapped amount column')
    expect(getWorkbookMapping(db, folder)?.columns).toBeNull()
  })
})

describe('sample desk refusal (negative control)', () => {
  const markSample = (db: DatabaseHandle, folder: string): void => {
    const { setSetting } = settingsRepo
    setSetting(db, 'sample_data', '1')
    setSetting(db, 'sample_source_path', folder)
  }

  it('refuses to pick a workbook while the sample desk is active', async () => {
    const folder = freshDirectory('nexuus-connect-folder-')
    const picked = join(folder, 'sales.xlsx')
    writeFileSync(picked, salesXlsx())
    const { db, api, pickFile } = setup(picked, folder)
    markSample(db, folder)

    const error = await api.pickFile().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WorkbookDeltaError)
    expect((error as Error).message).toContain('sample desk')
    expect(pickFile).not.toHaveBeenCalled()
    expect(getWorkbookMapping(db, folder)).toBeNull()
  })

  it('cannot clear the active sample mapping or its existing baseline', async () => {
    const folder = freshDirectory('nexuus-connect-sample-')
    const picked = join(folder, 'sales.xlsx')
    writeFileSync(picked, salesXlsx())
    const { db, api } = setup(picked, folder)
    await api.pickFile()
    const columns = {
      deal: 'Deal',
      region: 'Region',
      stage: 'Stage',
      amount: 'Amount',
      close: 'Close date',
    }
    await api.setMapping({ fileName: 'sales.xlsx', sheet: 'Pipeline', columns })
    await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })
    const before = listSnapshots(db, folder)
    expect(before).toHaveLength(1)
    markSample(db, folder)
    await expect(api.clearMapping()).rejects.toMatchObject({
      code: 'mapping_invalid',
      message: expect.stringContaining('Clear samples'),
    })
    expect(getWorkbookMapping(db, folder)?.columns).toEqual(columns)
    expect(listSnapshots(db, folder)).toEqual(before)
  })

  it('refuses to save a mapping while the sample desk is active', async () => {
    const folder = freshDirectory('nexuus-connect-folder-')
    const { db, api } = setup(null, folder)
    markSample(db, folder)

    const saved = await api.setMapping({
      fileName: 'sales.xlsx',
      sheet: 'Pipeline',
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Amount',
        close: 'Close date',
      },
    })
    expect(saved.ok).toBe(false)
    if (!saved.ok) expect(saved.reason).toContain('sample desk')
    expect(getWorkbookMapping(db, folder)).toBeNull()
  })
})

it('offers headers beyond the bounded grid without sharing their row values', async () => {
  const folder = freshDirectory('nexuus-connect-wide-')
  const path = join(folder, 'wide.csv')
  const headers = Array.from({ length: 12 }, (_, i) => `Field ${i}`)
  const other = 'unmapped extra cell'
  writeFileSync(
    path,
    [...headers, ...HEADER, ' '.repeat(15), 'x'.repeat(260)].join(',') +
      '\n' +
      [...headers, 'Acme', 'EU', 'Open', '123.45', '2026-03-03', other, other].join(',') +
      '\n',
  )
  const { api, db } = setup(path, folder)
  const pick = await api.pickFile()
  expect(pick.changed).toBe(true)
  if (!pick.changed) return
  expect(pick.preview.columns).toEqual(headers)
  expect(pick.preview.rows[0]).toHaveLength(12)
  expect(pick.preview.mappingColumns).toEqual([...headers, ...HEADER])
  expect(JSON.stringify(pick.preview)).not.toContain(other)
  expect(
    await api.setMapping({
      fileName: 'wide.csv',
      sheet: null,
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Amount',
        close: 'Close date',
      },
    }),
  ).toEqual({ ok: true })
  expect(listSnapshots(db, folder)).toEqual([])
})
