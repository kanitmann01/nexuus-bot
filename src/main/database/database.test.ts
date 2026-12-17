// @vitest-environment node
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { createInboxCardsApi } from '../inbox/inbox-card-service'
import { DATABASE_FILE_NAME, type DatabaseHandle, openDatabase } from './database'
import journal from './migrations/meta/_journal.json'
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

/** A raw database at `directory` with every migration up to and including `tag` applied. */
const databaseThrough = (directory: string, tag: string): Database.Database => {
  const old = new Database(join(directory, DATABASE_FILE_NAME))
  old.exec(
    'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at INTEGER NOT NULL)',
  )
  const head = journal.entries.find((entry) => entry.tag === tag)
  const applied = journal.entries
    .filter((entry) => head !== undefined && entry.when <= head.when)
    .toSorted((a, b) => a.when - b.when || a.idx - b.idx)
  const migrationsDir = join(import.meta.dirname, 'migrations')
  for (const entry of applied) {
    const sql = readFileSync(join(migrationsDir, `${entry.tag}.sql`), 'utf8')
    for (const statement of sql.split('--> statement-breakpoint')) {
      if (statement.trim()) old.exec(statement)
    }
    old
      .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
      .run(createHash('sha256').update(sql).digest('hex'), entry.when)
  }
  return old
}

describe('openDatabase', () => {
  it('upgrades a 0016 inbox without re-announcing cards the old watermark had covered', () => {
    const directory = freshDirectory()
    const watermark = new Date(2026, 11, 13, 10).getTime()
    const old = databaseThrough(directory, '0016_local_profile')
    try {
      old
        .prepare("INSERT INTO meta (key,value,updated_at) VALUES ('inbox_cards_last_seen_at',?,?)")
        .run(String(watermark), watermark)
      const insert = old.prepare(
        `INSERT INTO inbox_cards (id,kind,origin,title,body,action_label,created_at,notified_at)
         VALUES (?,'suggestion','fixture',?,'synthetic','Done',?,?)`,
      )
      insert.run('older', 'Older', watermark - 1, watermark - 1)
      insert.run('boundary', 'At the boundary', watermark, watermark)
      insert.run('pending', 'Quiet earlier', watermark - 1, null)
      insert.run('new', 'Later', watermark + 1, watermark + 1)
    } finally {
      old.close()
    }

    const upgraded = openDatabase(directory)
    try {
      const cards = createInboxCardsApi(upgraded, { now: () => new Date(watermark + 2) })
      const owner = {}
      const displayed = cards.list(owner)
      expect(displayed.waiting.map((card) => card.title).sort()).toEqual([
        'At the boundary',
        'Later',
        'Older',
        'Quiet earlier',
      ])
      expect(displayed.newSinceLooked).toMatchObject({ count: 1, more: false })
      if (!displayed.newSinceLooked) throw new Error('Expected one new card after upgrade')
      expect(cards.acknowledgeLooked(owner, displayed.newSinceLooked.receipt)).toBe(true)
      expect(cards.list(owner).newSinceLooked).toBeNull()
    } finally {
      upgraded.close()
    }
  })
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

  it('upgrades a 0010 database to the onboarding log without losing data', () => {
    const directory = freshDirectory()
    const old = databaseThrough(directory, '0010_closed_starfox')
    old
      .prepare("INSERT INTO meta (key, value, updated_at) VALUES ('data_source_path','/x',1)")
      .run()
    expect(
      old.prepare("SELECT name FROM sqlite_master WHERE name='onboarding_events'").get(),
    ).toBeUndefined()
    old.close()

    const upgraded = openDatabase(directory)
    try {
      expect(
        upgraded.sqlite
          .prepare("SELECT name FROM sqlite_master WHERE name='onboarding_events'")
          .get(),
      ).toEqual({ name: 'onboarding_events' })
      expect(
        upgraded.sqlite.prepare("SELECT value FROM meta WHERE key='data_source_path'").get(),
      ).toEqual({ value: '/x' })
      expect(migrationCount(upgraded)).toBe(journal.entries.length)
    } finally {
      upgraded.close()
    }
  })

  // pins: migration 0012 is additive, so a pre-existing call row survives with null text
  it('upgrades a 0011 database and keeps model call rows with null text', () => {
    const directory = freshDirectory()
    const old = databaseThrough(directory, '0011_onboarding_events')
    old
      .prepare(
        `INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome, request_bytes, response_bytes)
         VALUES ('old-call', 'https://example.test', 1, 'ask', 2, 'complete', 3, 4)`,
      )
      .run()
    old.close()

    const upgraded = openDatabase(directory)
    try {
      const columns = (upgraded.sqlite.pragma('table_info(model_calls)') as { name: string }[]).map(
        (column) => column.name,
      )
      expect(columns).toEqual(
        expect.arrayContaining([
          'request_text',
          'response_text',
          'request_truncated',
          'response_truncated',
        ]),
      )
      expect(
        upgraded.sqlite
          .prepare(
            "SELECT request_text, response_text, request_truncated, response_truncated FROM model_calls WHERE id = 'old-call'",
          )
          .get(),
      ).toEqual({
        request_text: null,
        response_text: null,
        request_truncated: 0,
        response_truncated: 0,
      })
      expect(migrationCount(upgraded)).toBe(journal.entries.length)
    } finally {
      upgraded.close()
    }
  })

  // pins: migration 0014 is additive, so mail inbox lines survive untouched
  it('upgrades a 0013 database to the suggestion card tables without losing inbox lines', () => {
    const directory = freshDirectory()
    const old = databaseThrough(directory, '0013_activity_events')
    old
      .prepare(
        "INSERT INTO inbox_items (id, title, body, source, received_at, read) VALUES ('keep-me', 'Keep', 'Body', 'mail', 123, 0)",
      )
      .run()
    expect(
      old.prepare("SELECT name FROM sqlite_master WHERE name='inbox_cards'").get(),
    ).toBeUndefined()
    old.close()

    const upgraded = openDatabase(directory)
    try {
      expect(
        upgraded.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='inbox_cards'").get(),
      ).toEqual({ name: 'inbox_cards' })
      expect(
        upgraded.sqlite
          .prepare("SELECT name FROM sqlite_master WHERE name='inbox_notifications'")
          .get(),
      ).toEqual({ name: 'inbox_notifications' })
      expect(
        upgraded.sqlite.prepare("SELECT title FROM inbox_items WHERE id='keep-me'").get(),
      ).toEqual({ title: 'Keep' })
      expect(migrationCount(upgraded)).toBe(journal.entries.length)
    } finally {
      upgraded.close()
    }
  })

  // pins: migration 0015 is additive, so cards and settings survive untouched
  it('upgrades a 0014 database to the digest table without losing cards or settings', () => {
    const directory = freshDirectory()
    const old = databaseThrough(directory, '0014_nervous_mulholland_black')
    old
      .prepare(
        `INSERT INTO inbox_cards (id, kind, origin, title, body, action_label, created_at)
         VALUES ('keep-card', 'brief', 'loop', 'Keep', 'Body', 'Got it', 123)`,
      )
      .run()
    old
      .prepare("INSERT INTO meta (key, value, updated_at) VALUES ('data_source_path','/x',1)")
      .run()
    expect(
      old.prepare("SELECT name FROM sqlite_master WHERE name='agent_digest'").get(),
    ).toBeUndefined()
    old.close()

    const upgraded = openDatabase(directory)
    try {
      expect(
        upgraded.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='agent_digest'").get(),
      ).toEqual({ name: 'agent_digest' })
      expect(
        (
          upgraded.sqlite.prepare('SELECT count(*) AS count FROM agent_digest').get() as {
            count: number
          }
        ).count,
      ).toBe(0)
      expect(
        upgraded.sqlite.prepare("SELECT title FROM inbox_cards WHERE id='keep-card'").get(),
      ).toEqual({ title: 'Keep' })
      expect(
        upgraded.sqlite.prepare("SELECT value FROM meta WHERE key='data_source_path'").get(),
      ).toEqual({ value: '/x' })
      expect(migrationCount(upgraded)).toBe(journal.entries.length)
    } finally {
      upgraded.close()
    }
  })
})
