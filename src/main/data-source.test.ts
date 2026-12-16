// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDataSourceApi } from './data-source'
import { type DatabaseHandle, openDatabase } from './database/database'
import { DATA_SOURCE_SETTING_KEY, getSetting } from './database/settings-repository'

import { listSnapshots } from './database/workbook-snapshot-repository'
import { chooseWorkbookFile, saveWorkbookMapping } from './workbook/workbook-delta-service'

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDatabase = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-data-source-'))
  temporaryDirectories.push(directory)
  const handle = openDatabase(directory)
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

const defaultPath = join(tmpdir(), 'nexuus-default-data')

describe('data source api', () => {
  it('reports the app default before anything was chosen', () => {
    const api = createDataSourceApi(freshDatabase(), defaultPath, async () => null)

    expect(api.get()).toEqual({ path: resolve(defaultPath), isDefault: true })
  })

  it('persists a chosen folder and reports it as no longer the default', () => {
    const database = freshDatabase()
    const api = createDataSourceApi(database, defaultPath, async () => null)
    const chosen = join(tmpdir(), 'chosen-folder')

    expect(api.set(chosen)).toEqual({ path: resolve(chosen) })
    expect(api.get()).toEqual({ path: resolve(chosen), isDefault: false })
    expect(getSetting(database, DATA_SOURCE_SETTING_KEY)).toBe(resolve(chosen))
  })

  it('stores the resolved default when null is submitted', () => {
    const api = createDataSourceApi(freshDatabase(), defaultPath, async () => null)

    expect(api.set(null)).toEqual({ path: resolve(defaultPath) })
    expect(api.get()).toEqual({ path: resolve(defaultPath), isDefault: true })
  })

  it('returns the picked folder resolved, and null when cancelled', async () => {
    const pickFolder = vi.fn(async () => join(tmpdir(), 'picked-folder'))
    const api = createDataSourceApi(freshDatabase(), defaultPath, pickFolder)

    expect(await api.pick()).toBe(resolve(join(tmpdir(), 'picked-folder')))
    expect(pickFolder).toHaveBeenCalledTimes(1)

    const cancelled = createDataSourceApi(freshDatabase(), defaultPath, async () => null)
    expect(await cancelled.pick()).toBeNull()
  })

  it('checks the chosen folder, and the default when path is null', async () => {
    const withWorkbook = mkdtempSync(join(tmpdir(), 'nexuus-check-folder-'))
    temporaryDirectories.push(withWorkbook)
    const emptyDefault = mkdtempSync(join(tmpdir(), 'nexuus-check-default-'))
    temporaryDirectories.push(emptyDefault)
    writeFileSync(
      join(withWorkbook, 'workbook.csv'),
      'id,text,amount_cents,updated_at\n1,hello,100,2026-03-01T09:00:00Z\n',
    )
    const api = createDataSourceApi(freshDatabase(), emptyDefault, async () => null)

    expect(await api.check(withWorkbook)).toEqual({ status: 'found' })
    expect(await api.check(null)).toEqual({ status: 'missing' })
  })
})

it('rechecks the mapped workbook without taking a snapshot or trusting a legacy fallback', async () => {
  const db = freshDatabase()
  const folder = mkdtempSync(join(tmpdir(), 'nexuus-mapped-check-'))
  temporaryDirectories.push(folder)
  const filePath = join(folder, 'Sales pipeline.csv')
  const sales = 'Deal,Region,Stage,Amount,Close\nAcme,EU,Won,25,2026-04-01\n'
  writeFileSync(filePath, sales)
  chooseWorkbookFile({ db, dataSourcePath: folder, filePath, now: 1 })
  const api = createDataSourceApi(db, folder, async () => null)
  expect(await api.check(null)).toEqual({ status: 'missing' })
  expect(
    await saveWorkbookMapping({
      db,
      dataSourcePath: folder,
      now: 2,
      mapping: {
        fileName: 'Sales pipeline.csv',
        sheet: null,
        columns: {
          deal: 'Deal',
          region: 'Region',
          stage: 'Stage',
          amount: 'Amount',
          close: 'Close',
        },
      },
    }),
  ).toEqual({ ok: true })
  expect(await api.check(null)).toEqual({ status: 'found' })
  expect(await api.check(folder)).toEqual({ status: 'found' })
  writeFileSync(
    join(folder, 'workbook.csv'),
    'id,text,amount_cents,updated_at\n1,OK,1,2026-03-01T00:00:00Z\n',
  )
  writeFileSync(filePath, sales.replace('25,', 'bad,'))
  expect(await api.check(folder)).toEqual({ status: 'invalid', reason: 'malformed' })
  rmSync(filePath)
  expect(await api.check(folder)).toEqual({ status: 'missing' })
  expect(listSnapshots(db, folder)).toEqual([])
})
