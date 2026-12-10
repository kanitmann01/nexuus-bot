// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from './database'
import { meta } from './schema'
import {
  compareVersions,
  confirmRunningVersion,
  defaultMailFolder,
  getRollbackTarget,
  getSetting,
  getUpdateChannel,
  LAST_KNOWN_GOOD_VERSION_SETTING_KEY,
  MAIL_FOLDER_NAME,
  recordRunningVersion,
  setSetting,
  setUpdateChannel,
} from './settings-repository'

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDatabase = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-settings-'))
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

describe('settings repository', () => {
  it('defaults update channel to alpha and persists stable', () => {
    const database = freshDatabase()
    expect(getUpdateChannel(database)).toBe('alpha')
    setUpdateChannel(database, 'stable')
    expect(getUpdateChannel(database)).toBe('stable')
    expect(getSetting(database, 'update_channel')).toBe('stable')
    setSetting(database, 'update_channel', 'invalid')
    expect(getUpdateChannel(database)).toBe('alpha')
  })
  it('returns null for a setting that was never written', () => {
    expect(getSetting(freshDatabase(), 'data_source_path')).toBeNull()
  })

  it('stores a value that can be read back', () => {
    const database = freshDatabase()
    const now = new Date('2026-02-03T04:05:06.000Z')

    setSetting(database, 'data_source_path', 'D:/nexuus-data', now)

    expect(getSetting(database, 'data_source_path')).toBe('D:/nexuus-data')
    expect(database.orm.select().from(meta).all()).toEqual([
      { key: 'data_source_path', value: 'D:/nexuus-data', updatedAt: now },
    ])
  })

  it('replaces an existing value instead of adding a second row', () => {
    const database = freshDatabase()

    setSetting(database, 'data_source_path', 'D:/first', new Date('2026-01-01T00:00:00.000Z'))
    setSetting(database, 'data_source_path', 'D:/second', new Date('2026-01-02T00:00:00.000Z'))

    expect(getSetting(database, 'data_source_path')).toBe('D:/second')
    expect(database.orm.select().from(meta).all()).toHaveLength(1)
  })

  it('keeps unrelated settings apart', () => {
    const database = freshDatabase()

    setSetting(database, 'data_source_path', 'D:/data')
    setSetting(database, 'other', 'value')

    expect(getSetting(database, 'data_source_path')).toBe('D:/data')
    expect(getSetting(database, 'other')).toBe('value')
  })

  it('records the running version only when it changes and returns the one it replaced', () => {
    const database = freshDatabase()
    expect(recordRunningVersion(database, '0.2.0-alpha.1')).toBeNull()
    expect(recordRunningVersion(database, '0.2.0-alpha.1')).toBe('0.2.0-alpha.1')
    expect(recordRunningVersion(database, '0.2.0-alpha.2')).toBe('0.2.0-alpha.1')
    expect(database.orm.select().from(meta).all()).toHaveLength(1)
  })

  it('never lets version bookkeeping break startup', () => {
    const broken = {
      orm: {
        select: () => {
          throw new Error('disk gone')
        },
      },
    } as never
    expect(recordRunningVersion(broken, '1.0.0')).toBeNull()
  })

  it('promotes the upgraded-from version after a load, but never on a rollback', () => {
    const database = freshDatabase()
    confirmRunningVersion(database, '1.0.0', '2.0.0')
    expect(getRollbackTarget(database, '2.0.0')).toBe('1.0.0')
    confirmRunningVersion(database, '2.0.0', '1.0.0')
    expect(getSetting(database, LAST_KNOWN_GOOD_VERSION_SETTING_KEY)).toBe('1.0.0')
    expect(getRollbackTarget(database, '1.0.0')).toBeNull()
    expect(getRollbackTarget(database, '0.9.0')).toBeNull()
  })

  it.each([
    ['1.0.0-alpha.1', '1.0.0-alpha.2', -1],
    ['1.0.0-alpha.2', '1.0.0', -1],
    ['1.0.0', '1.0.0', 0],
    ['1.10.0', '1.9.0', 1],
    ['1.0.0+build', '1.0.0', 0],
  ])('orders %s against %s as %i', (a, b, expected) => {
    expect(Math.sign(compareVersions(a, b))).toBe(expected)
  })
})

describe('the default mail folder', () => {
  it('follows OneDrive, prefers a work account, and is null without one', () => {
    expect(defaultMailFolder({ OneDrive: join('C:', 'Users', 'k', 'OneDrive') })).toBe(
      join('C:', 'Users', 'k', 'OneDrive', MAIL_FOLDER_NAME),
    )
    expect(
      defaultMailFolder({
        OneDrive: join('C:', 'personal'),
        OneDriveCommercial: join('C:', 'work'),
      }),
    ).toBe(join('C:', 'work', MAIL_FOLDER_NAME))
    expect(defaultMailFolder({})).toBeNull()
  })
})
