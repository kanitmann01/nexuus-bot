// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from './database/database'
import { listInboxItems } from './database/inbox-repository'
import {
  DATA_SOURCE_SETTING_KEY,
  getSetting,
  isSampleDataActive,
  setSetting,
} from './database/settings-repository'
import { createSampleDeskApi } from './sample-desk'
import { readWorkbookDelta } from './workbook/workbook-delta-service'

let directory: string
let database: DatabaseHandle
const now = new Date('2026-12-10T12:00:00.000Z')

const dataSource = {
  get: () => {
    const stored = getSetting(database, DATA_SOURCE_SETTING_KEY)
    return { path: stored ?? directory, isDefault: stored === null }
  },
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'nexuus-sample-desk-'))
  database = openDatabase(join(directory, 'data'))
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true })
})

const create = () => createSampleDeskApi(database, directory, dataSource, () => now)

describe('the sample desk', () => {
  it('writes a real workbook and a baseline, seeds labelled inbox lines and selects it', async () => {
    const sample = create()
    const result = sample.use()

    expect(result.active).toBe(true)
    expect(getSetting(database, DATA_SOURCE_SETTING_KEY)).toBe(result.path)
    expect(isSampleDataActive(database)).toBe(true)
    expect(sample.isActive()).toBe(true)
    expect(existsSync(join(result.path, 'workbook.csv'))).toBe(true)
    expect(readFileSync(join(result.path, 'workbook.csv'), 'utf8')).toMatch(
      /^id,text,amount_cents,updated_at\n/,
    )
    const inbox = listInboxItems(database)
    expect(inbox).toHaveLength(3)
    expect(inbox.every((item) => item.source === 'Sample')).toBe(true)

    const brief = await readWorkbookDelta({
      db: database,
      dataSourcePath: result.path,
      now: now.getTime(),
    })
    expect(brief.status).toBe('ok')
    if (brief.status !== 'ok') throw new Error('expected a readable sample workbook')
    expect(brief.delta.added).toHaveLength(1)
    expect(brief.delta.changed).toHaveLength(1)
    expect(brief.delta.removed).toHaveLength(1)
  })

  it('defaults its clock to now', () => {
    const sample = createSampleDeskApi(database, directory, dataSource)

    expect(sample.use().active).toBe(true)
  })

  it('is not active when the folder no longer matches the sample', () => {
    const sample = create()
    sample.use()
    setSetting(database, DATA_SOURCE_SETTING_KEY, 'C:/somewhere/else')

    expect(isSampleDataActive(database)).toBe(true)
    expect(sample.isActive()).toBe(false)
  })

  it('rolls back activation when the store refuses the write', () => {
    const sample = create()
    const transaction = vi.spyOn(database.orm, 'transaction').mockImplementationOnce(() => {
      throw new Error('disk gone')
    })

    expect(() => sample.use()).toThrow('disk gone')
    transaction.mockRestore()

    expect(isSampleDataActive(database)).toBe(false)
    expect(getSetting(database, DATA_SOURCE_SETTING_KEY)).toBeNull()
  })

  it('seeds once, clears in one action, restores the prior folder and never re-seeds', () => {
    const sample = create()
    sample.use()
    sample.use()
    expect(listInboxItems(database)).toHaveLength(3)

    expect(sample.isActive()).toBe(true)
    expect(sample.clear()).toEqual({ cleared: true })
    expect(listInboxItems(database)).toHaveLength(0)
    expect(isSampleDataActive(database)).toBe(false)
    expect(sample.isActive()).toBe(false)
    // Clearing moves the desk back to the folder it read before the sample.
    expect(getSetting(database, DATA_SOURCE_SETTING_KEY)).toBe(directory)
    expect(sample.clear()).toEqual({ cleared: false })

    // Explicitly choosing the sample again is allowed, but the cleared rows stay gone.
    sample.use()
    expect(isSampleDataActive(database)).toBe(true)
    expect(sample.isActive()).toBe(true)
    expect(listInboxItems(database)).toHaveLength(0)
  })
})
