// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../../src/main/database/database.ts'
import { inboxItems, meta } from '../../src/main/database/schema.ts'
import { HarnessError } from './corpus.ts'
import { createStoreTargets } from './store-targets.ts'

const directories: string[] = []
const handles: DatabaseHandle[] = []

const freshDatabase = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-store-targets-'))
  directories.push(directory)
  const handle = openDatabase(directory)
  handles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    handle.close()
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('createStoreTargets', () => {
  it('reads inbox items through the repository, newest first', () => {
    const database = freshDatabase()
    database.orm
      .insert(inboxItems)
      .values([
        {
          id: 'older',
          title: 'Older',
          body: '',
          source: 'agent',
          receivedAt: new Date('2026-01-01T00:00:00.000Z'),
          read: false,
        },
        {
          id: 'newer',
          title: 'Newer',
          body: '',
          source: 'agent',
          receivedAt: new Date('2026-01-02T00:00:00.000Z'),
          read: true,
        },
      ])
      .run()

    expect(createStoreTargets(database)['inbox.list']?.({}, context)).toEqual([
      {
        id: 'newer',
        title: 'Newer',
        body: '',
        source: 'agent',
        receivedAt: Date.parse('2026-01-02T00:00:00.000Z'),
        read: true,
      },
      {
        id: 'older',
        title: 'Older',
        body: '',
        source: 'agent',
        receivedAt: Date.parse('2026-01-01T00:00:00.000Z'),
        read: false,
      },
    ])

    expect(createStoreTargets(database)['inbox.list']?.({ limit: 1 }, context)).toEqual([
      {
        id: 'newer',
        title: 'Newer',
        body: '',
        source: 'agent',
        receivedAt: Date.parse('2026-01-02T00:00:00.000Z'),
        read: true,
      },
    ])
  })

  it('reads a meta value and answers null for a missing key', () => {
    const database = freshDatabase()
    database.orm
      .insert(meta)
      .values({ key: 'quiet_hours', value: '0', updatedAt: new Date('2026-01-01T00:00:00.000Z') })
      .run()
    const registry = createStoreTargets(database)

    expect(registry['meta.get']?.({ key: 'quiet_hours' }, context)).toBe('0')
    expect(registry['meta.get']?.({ key: 'absent' }, context)).toBeNull()
  })

  it('rejects a meta request without a string key', () => {
    const registry = createStoreTargets(freshDatabase())

    expect(() => registry['meta.get']?.({}, context)).toThrow(HarnessError)
    expect(() => registry['meta.get']?.({ key: 1 }, context)).toThrow(HarnessError)
  })
})

const context = { clock: 1_735_689_600, now: 1_735_689_600 }
