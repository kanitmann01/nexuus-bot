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
  type CalendarIndex,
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

describe('calendar store: migration', () => {
  it('creates the three calendar tables on a fresh data folder', () => {
    const db = fresh()
    const tables = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'calendar_%'")
      .all() as { name: string }[]
    expect(tables.map((table) => table.name).sort()).toEqual([
      'calendar_breakdowns',
      'calendar_checks',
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
  })

  it('keeps checks, the cache and flags across a reopen', () => {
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

  it('upgrades a database at 0007 without touching its existing data', () => {
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-upgrade-'))
    directories.push(directory)
    const path = join(directory, DATABASE_FILE_NAME)
    const old = new Database(path)
    old.exec(
      'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at INTEGER NOT NULL)',
    )
    for (const entry of journal.entries.filter((e) => e.idx <= 7)) {
      const sql = readFileSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8')
      for (const statement of sql.split('--> statement-breakpoint')) {
        if (statement.trim()) old.exec(statement)
      }
      old
        .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
        .run(createHash('sha256').update(sql).digest('hex'), entry.when)
    }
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
        n: 8,
      },
    )
    expect(
      upgraded.sqlite.prepare("SELECT value FROM meta WHERE key='data_source_path'").get(),
    ).toEqual({
      value: '/x',
    })
    setCheck(upgraded, 'evt-after-upgrade', 0, true)
    expect(getChecks(upgraded, 'evt-after-upgrade')).toEqual(new Map([[0, true]]))
  })
})

describe('calendar store: checks', () => {
  it('returns an empty mapping for an event that was never touched', () => {
    expect(getChecks(fresh(), 'evt-empty')).toEqual(new Map())
  })

  it('records checked and unchecked positions, and replaces an earlier value', () => {
    const db = fresh()
    setCheck(db, 'evt-1', 0, true)
    setCheck(db, 'evt-1', 1, false)
    expect(getChecks(db, 'evt-1')).toEqual(
      new Map<CalendarIndex, boolean>([
        [0, true],
        [1, false],
      ]),
    )

    setCheck(db, 'evt-1', 0, false) // untick works
    expect(getChecks(db, 'evt-1')).toEqual(
      new Map<CalendarIndex, boolean>([
        [0, false],
        [1, false],
      ]),
    )
  })

  it('keeps events separate and carries unicode ids unchanged', () => {
    const db = fresh()
    const unicodeId = 'événement-日本語-👍'
    setCheck(db, unicodeId, 0, true)
    setCheck(db, 'other', 0, false)
    expect(getChecks(db, unicodeId)).toEqual(new Map([[0, true]]))
    expect(getChecks(db, 'other')).toEqual(new Map([[0, false]]))
  })

  it('keeps every digit of a large position', () => {
    const db = fresh()
    const safe = Number.MAX_SAFE_INTEGER
    const beyond = 9_007_199_254_740_993n // 2^53 + 1, not representable as a number
    setCheck(db, 'evt-large', safe, true)
    setCheck(db, 'evt-large', beyond, false)

    const checks = getChecks(db, 'evt-large')
    expect(checks.get(safe)).toBe(true)
    expect(checks.get(beyond)).toBe(false)
    expect(checks.has(9_007_199_254_740_992)).toBe(false)
  })

  it('refuses an unsafe number position instead of losing a digit', () => {
    const db = fresh()
    expect(() => setCheck(db, 'evt', Number.MAX_SAFE_INTEGER + 1, true)).toThrow(RangeError)
    expect(() => setCheck(db, 'evt', 1.5, true)).toThrow(TypeError)
  })
})

describe('calendar store: breakdown cache', () => {
  it('answers null when nothing is cached', () => {
    expect(cachedBreakdown(fresh(), 'missing')).toBeNull()
  })

  it('round-trips unicode and nested payloads, replacing an earlier value', () => {
    const db = fresh()
    const first = { subtasks: ['Prépare le budget', '日本語'], followups: [] }
    saveBreakdown(db, 'evt-1:fr', first)
    expect(cachedBreakdown(db, 'evt-1:fr')).toEqual(first)

    const second = { subtasks: ['Résumé'], nested: { count: 2, list: [true, null] } }
    saveBreakdown(db, 'evt-1:fr', second)
    expect(cachedBreakdown(db, 'evt-1:fr')).toEqual(second)
  })

  it('keeps a large exact number as a JSON number', () => {
    const db = fresh()
    const payload = { big: Number.MAX_SAFE_INTEGER, exponent: 1e21, small: 1e-7 }
    saveBreakdown(db, 'numbers', payload)
    expect(cachedBreakdown(db, 'numbers')).toEqual(payload)
  })
})

describe('calendar store: flags and the chosen calendar path', () => {
  it('answers null for a flag that was never set and replaces an existing one', () => {
    const db = fresh()
    expect(getFlag(db, 'calendar_first_detected')).toBeNull()
    setFlag(db, 'calendar_first_detected', 'yes')
    expect(getFlag(db, 'calendar_first_detected')).toBe('yes')
    setFlag(db, 'calendar_first_detected', 'no')
    expect(getFlag(db, 'calendar_first_detected')).toBe('no')
  })

  it('stores unicode values unchanged', () => {
    const db = fresh()
    setFlag(db, 'note', 'réunion à 14h 👍')
    expect(getFlag(db, 'note')).toBe('réunion à 14h 👍')
  })

  it('sets, reads and clears the chosen path without touching other state', () => {
    const db = fresh()
    expect(getCalendarPath(db)).toBeNull()

    setCalendarPath(db, 'C:/Calendars/日本語.ics')
    setFlag(db, 'calendar_first_detected', 'yes')
    setCheck(db, 'evt-1', 0, true)
    saveBreakdown(db, 'evt-1', { subtasks: ['a'] })
    expect(getCalendarPath(db)).toBe('C:/Calendars/日本語.ics')

    clearCalendarPath(db)
    expect(getCalendarPath(db)).toBeNull()
    expect(getFlag(db, CALENDAR_PATH_KEY)).toBeNull()
    expect(getFlag(db, 'calendar_first_detected')).toBe('yes')
    expect(getChecks(db, 'evt-1')).toEqual(new Map([[0, true]]))
    expect(cachedBreakdown(db, 'evt-1')).toEqual({ subtasks: ['a'] })
  })
})
