// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { DATABASE_FILE_NAME, type DatabaseHandle, openDatabase } from '../database/database'
import journal from '../database/migrations/meta/_journal.json'
import { handled, handledTs, isHandled, markHandled } from './mail-store'

const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'database', 'migrations')

const directories: string[] = []
const handles: DatabaseHandle[] = []

const fresh = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-mail-'))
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

describe('mail store: migration', () => {
  it('creates the handled-thread table on a fresh data folder', () => {
    const db = fresh()
    const columns = db.sqlite.pragma('table_info(mail_handled_threads)') as {
      name: string
      type: string
      notnull: number
      pk: number
    }[]
    expect(columns.map((c) => [c.name, c.type.toLowerCase(), c.notnull, c.pk])).toEqual([
      ['thread', 'text', 1, 1],
      ['handled_ts', 'real', 1, 0],
    ])
    // A fresh folder records the whole journal: seventeen migrations today.
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: 17,
    })
  })

  it('upgrades a database at 0008 without touching its existing data', () => {
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-mail-upgrade-'))
    directories.push(directory)
    const old = new Database(join(directory, DATABASE_FILE_NAME))
    old.exec(
      'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at INTEGER NOT NULL)',
    )
    const receipt = journal.entries.find((e) => e.tag === '0008_rainy_mother_askani')
    const beforeMail = journal.entries
      .filter((e) => receipt !== undefined && e.when <= receipt.when)
      .toSorted((a, b) => a.when - b.when || a.idx - b.idx)
    for (const entry of beforeMail) {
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
      old.prepare("SELECT name FROM sqlite_master WHERE name='mail_handled_threads'").get(),
    ).toBeUndefined()
    old.close()

    const upgraded = openDatabase(directory)
    handles.push(upgraded)
    expect(upgraded.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual(
      { n: 17 },
    )
    expect(
      upgraded.sqlite.prepare("SELECT value FROM meta WHERE key='data_source_path'").get(),
    ).toEqual({ value: '/x' })
    markHandled(upgraded, 'thread-after-upgrade', () => 7.5)
    expect(handled(upgraded)).toEqual(new Set(['thread-after-upgrade']))
  })
})

describe('mail store: limits', () => {
  it('answers empty for an untouched store', () => {
    const db = fresh()
    expect(handled(db)).toEqual(new Set())
    expect(isHandled(db, 'North contract')).toBe(false)
    expect(handledTs(db, 'North contract')).toBeNull()
  })

  it('carries unicode thread names unchanged and keeps the first marker', () => {
    const db = fresh()
    const thread = 'Contrat Nord - 日本語 - 👍'
    markHandled(db, thread, () => 1000.25)
    markHandled(db, thread, () => 2000.5) // a second decision must not churn the history
    markHandled(db, 'Q4 plan', () => 3000)
    expect(handled(db)).toEqual(new Set([thread, 'Q4 plan']))
    expect(isHandled(db, thread)).toBe(true)
    expect(handledTs(db, thread)).toBe(1000.25)
    expect(isHandled(db, 'West renewal')).toBe(false)
  })

  it('collapses two messages of one thread into one handled row', () => {
    const db = fresh()
    const thread = 'Re: North contract'
    markHandled(db, thread, () => 10)
    markHandled(db, thread, () => 20)
    expect(handled(db)).toEqual(new Set([thread]))
    expect(handledTs(db, thread)).toBe(10)
  })

  it('keeps every digit of large and fractional timestamps', () => {
    const db = fresh()
    markHandled(db, 'huge', () => Number.MAX_VALUE)
    markHandled(db, 'precise', () => 1_735_689_600.123456)
    markHandled(db, 'zero', () => 0)
    expect(handledTs(db, 'huge')).toBe(Number.MAX_VALUE)
    expect(handledTs(db, 'precise')).toBe(1_735_689_600.123456)
    // 0 is a real marker, not "unknown".
    expect(handledTs(db, 'zero')).toBe(0)
    expect(isHandled(db, 'zero')).toBe(true)
  })

  it('keeps the markers across a reopen', () => {
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-mail-reopen-'))
    directories.push(directory)

    const first = openDatabase(directory)
    markHandled(first, 'North contract', () => 1)
    first.close()

    const second = openDatabase(directory)
    handles.push(second)
    expect(handled(second)).toEqual(new Set(['North contract']))
    expect(handledTs(second, 'North contract')).toBe(1)
  })
})
