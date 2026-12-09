import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import {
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
} from '../../src/main/calendar/calendar-store.ts'
import type { DatabaseHandle } from '../../src/main/database/database.ts'
import * as schema from '../../src/main/database/schema.ts'
import { HarnessError } from './corpus.ts'
import type { TargetRegistry } from './runner.ts'

/**
 * Corpus targets for the calendar store, backed by a fresh in-memory database.
 *
 * Each case starts from an empty store, exactly like the Python oracle's
 * `sqlite3.connect(":memory:")`. The schema comes from the committed migration
 * files rather than a hand-written fixture, so a broken migration fails the
 * harness too.
 */

const MIGRATIONS_DIR = join(
  import.meta.dirname,
  '..',
  '..',
  'src',
  'main',
  'database',
  'migrations',
)

interface JournalEntry {
  readonly idx: number
  readonly when: number
  readonly tag: string
}

const applyMigrations = (sqlite: Database.Database): void => {
  const journal = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] }
  const entries = journal.entries.toSorted((a, b) => a.when - b.when || a.idx - b.idx)
  for (const entry of entries) {
    const sql = readFileSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8')
    for (const statement of sql.split('--> statement-breakpoint')) {
      if (statement.trim().length > 0) {
        sqlite.exec(statement)
      }
    }
  }
}

/** Run one case against a fresh migrated in-memory store, then close it. */
const withStore = <T>(action: (database: DatabaseHandle) => T): T => {
  const sqlite = new Database(':memory:')
  try {
    applyMigrations(sqlite)
    return action({
      orm: drizzle(sqlite, { schema }),
      sqlite,
      close: () => sqlite.close(),
    })
  } finally {
    sqlite.close()
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const record = (input: unknown, target: string): Record<string, unknown> => {
  if (!isRecord(input)) {
    throw new HarnessError(`${target} needs a JSON object input`)
  }
  return input
}

const text = (value: unknown, name: string): string => {
  if (typeof value !== 'string') {
    throw new HarnessError(`${name} must be a string`)
  }
  return value
}

const index = (value: unknown): CalendarIndex => {
  if (typeof value === 'number' || typeof value === 'bigint') {
    return value
  }
  throw new HarnessError('a calendar subtask index must be a number or a bigint')
}

const checked = (value: unknown): boolean => {
  if (typeof value !== 'boolean') {
    throw new HarnessError('a calendar check must be true or false')
  }
  return value
}

const stringList = (value: unknown, name: string): string[] => {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new HarnessError(`${name} must be an array of strings`)
  }
  return value
}

/** The store's int-keyed checks as the string-keyed mapping the bridge exposes. */
const checksJson = (checks: Map<CalendarIndex, boolean>): Record<string, boolean> =>
  Object.fromEntries([...checks].map(([idx, value]) => [String(idx), value]))

export const createCalendarTargets = (): TargetRegistry => ({
  'calendar.get-checks': (input) => {
    const data = record(input, 'calendar.get-checks')
    return withStore((database) => checksJson(getChecks(database, text(data.eventId, 'eventId'))))
  },

  'calendar.set-get-checks': (input) => {
    const data = record(input, 'calendar.set-get-checks')
    const eventId = text(data.eventId, 'eventId')
    const rawChecks = data.checks
    if (!Array.isArray(rawChecks)) {
      throw new HarnessError('checks must be an array of [index, checked] pairs')
    }
    const checks = rawChecks.map((item) => {
      if (!Array.isArray(item) || item.length !== 2) {
        throw new HarnessError('checks must be an array of [index, checked] pairs')
      }
      return [index(item[0]), checked(item[1])] as const
    })
    return withStore((database) => {
      for (const [idx, value] of checks) {
        setCheck(database, eventId, idx, value)
      }
      return checksJson(getChecks(database, eventId))
    })
  },

  'calendar.cached-breakdown': (input) => {
    const data = record(input, 'calendar.cached-breakdown')
    return withStore((database) => cachedBreakdown(database, text(data.cacheKey, 'cacheKey')))
  },

  'calendar.save-cached-breakdown': (input) => {
    const data = record(input, 'calendar.save-cached-breakdown')
    const cacheKey = text(data.cacheKey, 'cacheKey')
    const payloads = data.payloads
    if (!Array.isArray(payloads)) {
      throw new HarnessError('payloads must be an array')
    }
    return withStore((database) => {
      for (const payload of payloads) {
        saveBreakdown(database, cacheKey, payload)
      }
      return cachedBreakdown(database, cacheKey)
    })
  },

  'calendar.get-flag': (input) => {
    const data = record(input, 'calendar.get-flag')
    return withStore((database) => getFlag(database, text(data.key, 'key')))
  },

  'calendar.set-get-flag': (input) => {
    const data = record(input, 'calendar.set-get-flag')
    const key = text(data.key, 'key')
    const values = stringList(data.values, 'values')
    return withStore((database) => {
      for (const value of values) {
        setFlag(database, key, value)
      }
      return getFlag(database, key)
    })
  },

  'calendar.get-path': () => withStore((database) => getCalendarPath(database)),

  'calendar.set-get-path': (input) => {
    const data = record(input, 'calendar.set-get-path')
    const path = text(data.path, 'path')
    return withStore((database) => {
      setCalendarPath(database, path)
      return getCalendarPath(database)
    })
  },

  'calendar.clear-path': (input) => {
    const data = record(input, 'calendar.clear-path')
    const path = text(data.path, 'path')
    const otherKey = text(data.otherKey, 'otherKey')
    const otherValue = text(data.otherValue, 'otherValue')
    return withStore((database) => {
      setCalendarPath(database, path)
      setFlag(database, otherKey, otherValue)
      clearCalendarPath(database)
      return {
        path: getCalendarPath(database),
        other: getFlag(database, otherKey),
      }
    })
  },
})
