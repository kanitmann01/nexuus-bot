// @vitest-environment node
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DATABASE_FILE_NAME, type DatabaseHandle, openDatabase } from './database'
import { meta } from './schema'

const temporaryDirectories: string[] = []

const freshDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-db-'))
  temporaryDirectories.push(directory)
  return directory
}

const migrationCount = (handle: DatabaseHandle): number => {
  const row = handle.sqlite.prepare('SELECT count(*) AS count FROM __drizzle_migrations').get() as {
    count: number
  }
  return row.count
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('openDatabase', () => {
  it('creates the database file in a fresh folder and applies the schema', () => {
    const directory = join(freshDirectory(), 'nested', 'data')
    const handle = openDatabase(directory)

    try {
      expect(existsSync(join(directory, DATABASE_FILE_NAME))).toBe(true)
      expect(handle.sqlite.pragma('journal_mode', { simple: true })).toBe('wal')
      expect(handle.sqlite.pragma('foreign_keys', { simple: true })).toBe(1)

      const tables = handle.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[]
      expect(tables.map((table) => table.name)).toContain('meta')
      expect(migrationCount(handle)).toBeGreaterThan(0)
    } finally {
      handle.close()
    }
  })

  it('is idempotent when migrations run a second time', () => {
    const directory = freshDirectory()

    const first = openDatabase(directory)
    const appliedOnce = migrationCount(first)
    first.close()

    const second = openDatabase(directory)
    try {
      expect(migrationCount(second)).toBe(appliedOnce)
    } finally {
      second.close()
    }
  })

  it('keeps data when the same file is opened again', () => {
    const directory = freshDirectory()
    const updatedAt = new Date('2026-01-02T03:04:05.000Z')

    const first = openDatabase(directory)
    first.orm.insert(meta).values({ key: 'alpha', value: 'one', updatedAt }).run()
    first.close()

    const second = openDatabase(directory)
    try {
      expect(second.orm.select().from(meta).all()).toEqual([
        { key: 'alpha', value: 'one', updatedAt },
      ])
    } finally {
      second.close()
    }
  })
})
