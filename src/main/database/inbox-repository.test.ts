// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from './database'
import { listInboxItems, seedInboxIfEmpty } from './inbox-repository'
import { inboxItems } from './schema'

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDatabase = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-inbox-'))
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

describe('inbox repository', () => {
  it('lists nothing for a fresh store', () => {
    expect(listInboxItems(freshDatabase())).toEqual([])
  })

  it('seeds the starter items only when the store is empty', () => {
    const database = freshDatabase()
    const now = new Date('2026-02-03T04:05:06.000Z')

    expect(seedInboxIfEmpty(database, now)).toBe(2)
    expect(seedInboxIfEmpty(database, now)).toBe(0)
    expect(listInboxItems(database)).toHaveLength(2)
  })

  it('keeps existing rows when seeding runs again', () => {
    const database = freshDatabase()
    database.orm
      .insert(inboxItems)
      .values({
        id: 'real-message',
        title: 'A real message',
        body: 'Do not overwrite me.',
        source: 'user',
        receivedAt: new Date('2026-03-01T00:00:00.000Z'),
        read: true,
      })
      .run()

    expect(seedInboxIfEmpty(database)).toBe(0)
    expect(listInboxItems(database).map((item) => item.id)).toEqual(['real-message'])
  })

  it('lists newest first and serializes the timestamp as epoch milliseconds', () => {
    const database = freshDatabase()
    const older = new Date('2026-01-01T00:00:00.000Z')
    const newer = new Date('2026-01-02T00:00:00.000Z')
    database.orm
      .insert(inboxItems)
      .values([
        {
          id: 'older',
          title: 'Older',
          body: 'First in.',
          source: 'agent',
          receivedAt: older,
          read: false,
        },
        {
          id: 'newer',
          title: 'Newer',
          body: 'Second in.',
          source: 'agent',
          receivedAt: newer,
          read: true,
        },
      ])
      .run()

    expect(listInboxItems(database)).toEqual([
      {
        id: 'newer',
        title: 'Newer',
        body: 'Second in.',
        source: 'agent',
        receivedAt: newer.getTime(),
        read: true,
      },
      {
        id: 'older',
        title: 'Older',
        body: 'First in.',
        source: 'agent',
        receivedAt: older.getTime(),
        read: false,
      },
    ])
  })

  it('does not re-seed an Inbox the user emptied', () => {
    const database = freshDatabase()
    expect(seedInboxIfEmpty(database)).toBe(2)
    database.sqlite.prepare('DELETE FROM inbox_items').run()

    expect(seedInboxIfEmpty(database)).toBe(0)
    expect(listInboxItems(database)).toEqual([])
  })
})
