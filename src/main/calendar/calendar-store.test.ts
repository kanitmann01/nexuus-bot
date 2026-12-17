// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { DATABASE_FILE_NAME, type DatabaseHandle, openDatabase } from '../database/database'
import journal from '../database/migrations/meta/_journal.json'
import {
  CALENDAR_PATH_KEY,
  cachedBreakdown,
  clearCalendarPath,
  getCalendarPath,
  getChecks,
  getFlag,
  saveBreakdown,
  setCalendarPath,
  setCheck,
  setFlag,
} from './calendar-store'

const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'database', 'migrations')

const directories: string[] = []
const handles: DatabaseHandle[] = []

const fresh = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-'))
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

const openAt = (directory: string, tag: string): Database.Database => {
  const boundary = journal.entries.find((entry) => entry.tag === tag)
  if (!boundary) throw new Error('Missing starting migration')
  const sqlite = new Database(join(directory, DATABASE_FILE_NAME))
  sqlite.exec(
    'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at INTEGER NOT NULL)',
  )
  const migrations = journal.entries
    .filter((entry) => entry.when <= boundary.when)
    .toSorted((a, b) => a.when - b.when || a.idx - b.idx)
  for (const entry of migrations) {
    const sql = readFileSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8')
    for (const statement of sql.split('--> statement-breakpoint')) {
      if (statement.trim()) sqlite.exec(statement)
    }
    sqlite
      .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
      .run(createHash('sha256').update(sql).digest('hex'), entry.when)
  }
  return sqlite
}

describe('calendar store: migration', () => {
  it('creates the calendar tables on a fresh data folder', () => {
    const db = fresh()
    const tables = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'calendar_%'")
      .all() as { name: string }[]
    expect(tables.map((table) => table.name).sort()).toEqual([
      'calendar_breakdowns',
      'calendar_checks',
      'calendar_item_checks',
      'calendar_meta',
    ])

    const checks = db.sqlite.pragma('table_info(calendar_checks)') as {
      name: string
      type: string
      notnull: number
      pk: number
    }[]
    expect(
      checks.map((column) => [column.name, column.type.toLowerCase(), column.notnull, column.pk]),
    ).toEqual([
      ['event_id', 'text', 1, 1],
      ['idx', 'integer', 1, 2],
      ['checked', 'integer', 1, 0],
    ])
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: journal.entries.length,
    })
  })

  it('upgrades a database at 0006+0007 without touching its existing data', () => {
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-upgrade-'))
    directories.push(directory)
    const old = openAt(directory, '0007_wooden_brother_voodoo')
    old
      .prepare("INSERT INTO meta (key, value, updated_at) VALUES ('data_source_path','/x',1)")
      .run()
    expect(
      old.prepare("SELECT name FROM sqlite_master WHERE name='calendar_checks'").get(),
    ).toBeUndefined()
    old.close()

    const upgraded = openDatabase(directory)
    handles.push(upgraded)
    expect(upgraded.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual(
      {
        n: journal.entries.length,
      },
    )
    expect(
      upgraded.sqlite.prepare("SELECT value FROM meta WHERE key='data_source_path'").get(),
    ).toEqual({ value: '/x' })
    setCheck(upgraded, 'evt-after-upgrade', 0, true)
    expect(getChecks(upgraded, 'evt-after-upgrade')).toEqual(new Map([[0, true]]))
  })

  it('preserves old ordinal marks without assigning them to stable tasks during migration', () => {
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-stable-upgrade-'))
    directories.push(directory)
    const old = openAt(directory, '0017_inbox_displayed_receipt')
    try {
      old.prepare('INSERT INTO calendar_checks VALUES (?, ?, ?)').run('same-uid', 0, 1)
      expect(
        old.prepare("SELECT name FROM sqlite_master WHERE name='calendar_item_checks'").get(),
      ).toBeUndefined()
    } finally {
      old.close()
    }
    const upgraded = openDatabase(directory)
    handles.push(upgraded)
    expect(
      upgraded.sqlite.prepare('SELECT event_id, idx, checked FROM calendar_checks').all(),
    ).toEqual([{ event_id: 'same-uid', idx: 0, checked: 1 }])
    expect(upgraded.sqlite.prepare('SELECT * FROM calendar_item_checks').all()).toEqual([])
  })
})

describe('calendar store: limits', () => {
  it('answers empty for an untouched store', () => {
    const db = fresh()
    expect(getChecks(db, 'evt-empty')).toEqual(new Map())
    expect(cachedBreakdown(db, 'missing')).toBeNull()
    expect(getFlag(db, 'calendar_first_detected')).toBeNull()
    expect(getCalendarPath(db)).toBeNull()
  })

  it('carries unicode ids, payloads, flags and paths unchanged', () => {
    const db = fresh()
    const eventId = 'événement-日本語-👍'
    setCheck(db, eventId, 0, true)
    setCheck(db, eventId, 0, false) // untick replaces the earlier value
    setCheck(db, 'other', 0, true)
    expect(getChecks(db, eventId)).toEqual(new Map([[0, false]]))
    expect(getChecks(db, 'other')).toEqual(new Map([[0, true]]))

    const payload = { subtasks: ['Prépare le budget', '日本語'], followups: [] }
    saveBreakdown(db, eventId, payload)
    expect(cachedBreakdown(db, eventId)).toEqual(payload)

    setFlag(db, 'note', 'réunion à 14h 👍')
    expect(getFlag(db, 'note')).toBe('réunion à 14h 👍')
    setCalendarPath(db, 'C:/Calendars/日本語.ics')
    expect(getCalendarPath(db)).toBe('C:/Calendars/日本語.ics')
  })

  it('keeps every digit of a large position and a large JSON number', () => {
    const db = fresh()
    const safe = Number.MAX_SAFE_INTEGER
    const beyond = 9_007_199_254_740_993n // 2^53 + 1, not representable as a number
    setCheck(db, 'evt-large', safe, true)
    setCheck(db, 'evt-large', beyond, false)

    const checks = getChecks(db, 'evt-large')
    expect(checks.get(safe)).toBe(true)
    expect(checks.get(beyond)).toBe(false)
    expect(checks.has(9_007_199_254_740_992)).toBe(false)

    const payload = { big: Number.MAX_SAFE_INTEGER, exponent: 1e21, small: 1e-7 }
    saveBreakdown(db, 'numbers', payload)
    expect(cachedBreakdown(db, 'numbers')).toEqual(payload)

    expect(() => setCheck(db, 'evt', Number.MAX_SAFE_INTEGER + 1, true)).toThrow(RangeError)
    expect(() => setCheck(db, 'evt', 1.5, true)).toThrow(TypeError)
  })

  it('clears only the chosen path', () => {
    const db = fresh()
    setCalendarPath(db, 'C:/calendar.ics')
    setFlag(db, 'calendar_first_detected', 'yes')
    setCheck(db, 'evt-1', 0, true)
    saveBreakdown(db, 'evt-1', { subtasks: ['a'] })

    clearCalendarPath(db)
    expect(getCalendarPath(db)).toBeNull()
    expect(getFlag(db, CALENDAR_PATH_KEY)).toBeNull()
    expect(getFlag(db, 'calendar_first_detected')).toBe('yes')
    expect(getChecks(db, 'evt-1')).toEqual(new Map([[0, true]]))
    expect(cachedBreakdown(db, 'evt-1')).toEqual({ subtasks: ['a'] })
  })

  it('keeps the state across a reopen', () => {
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-reopen-'))
    directories.push(directory)

    const first = openDatabase(directory)
    setCheck(first, 'evt-1', 0, true)
    saveBreakdown(first, 'evt-1', { subtasks: ['a'] })
    setCalendarPath(first, 'C:/Calendars/日本語.ics')
    first.close()

    const second = openDatabase(directory)
    handles.push(second)
    expect(getChecks(second, 'evt-1')).toEqual(new Map([[0, true]]))
    expect(cachedBreakdown(second, 'evt-1')).toEqual({ subtasks: ['a'] })
    expect(getCalendarPath(second)).toBe('C:/Calendars/日本語.ics')
  })
})
