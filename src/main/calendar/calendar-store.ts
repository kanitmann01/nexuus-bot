import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { DatabaseHandle } from '../database/database'
import { calendarBreakdowns, calendarMeta } from '../database/schema'

/**
 * The calendar bridge's state store, ported from the legacy calendar store.
 *
 * Three tables: checkbox state per subtask (survives restarts), the breakdown
 * cache per event (a poll never re-asks the model), and a key/value table for
 * small flags (the chosen calendar file, the one-shot arrival flag).
 *
 * The connection is the app's local SQLite database. Schema creation is the
 * migration's job now, so there is no `ensure_schema` call on every open: the
 * migrator runs on every database open and is idempotent.
 */

/** Only the ORM and the raw connection are needed; tests can pass either. */
export type CalendarDatabase = Pick<DatabaseHandle, 'orm' | 'sqlite'>

/**
 * A subtask position. The legacy store uses a Python `int`, which is unbounded;
 * JavaScript numbers are exact only up to 2^53, so a position beyond that is a
 * `bigint`. SQLite's INTEGER is 64-bit, which both forms fit exactly.
 */
export type CalendarIndex = number | bigint

/** The `meta` key holding the explicitly chosen calendar file. */
export const CALENDAR_PATH_KEY = 'calendar_path'
const CALENDAR_CONNECTION_KEY = 'calendar_connection_revision'

export const getCalendarConnectionRevision = (database: CalendarDatabase): string =>
  getFlag(database, CALENDAR_CONNECTION_KEY) ?? 'legacy'

const checkIndex = (idx: CalendarIndex): CalendarIndex => {
  if (typeof idx === 'bigint') {
    return idx
  }
  if (!Number.isInteger(idx)) {
    throw new TypeError(`calendar subtask index must be an integer, got ${idx}`)
  }
  if (!Number.isSafeInteger(idx)) {
    throw new RangeError(
      `calendar subtask index ${idx} is beyond 2^53; pass it as a bigint to keep every digit`,
    )
  }
  return idx
}

/** Prefer a number when the stored integer is exactly representable, else a bigint. */
const fromStoredIndex = (text: string): CalendarIndex => {
  const exact = BigInt(text)
  const asNumber = Number(exact)
  return Number.isSafeInteger(asNumber) && BigInt(asNumber) === exact ? asNumber : exact
}

/**
 * Record one subtask's checkbox state, replacing an earlier value.
 *
 * `idx` is the subtask's position rather than its text, so the state follows
 * position if a breakdown is regenerated in a different order.
 */
export const setCheck = (
  database: CalendarDatabase,
  eventId: string,
  idx: CalendarIndex,
  checked: boolean,
): void => {
  database.sqlite
    .prepare(
      `INSERT INTO calendar_checks (event_id, idx, checked) VALUES (?, ?, ?)
       ON CONFLICT(event_id, idx) DO UPDATE SET checked = excluded.checked`,
    )
    .run(eventId, checkIndex(idx), checked ? 1 : 0)
}

/**
 * Return the checked state of each subtask, keyed by position.
 *
 * Only rows written for this event appear: a subtask never touched is absent
 * from the mapping rather than present as false.
 */
export const getChecks = (
  database: CalendarDatabase,
  eventId: string,
): Map<CalendarIndex, boolean> => {
  const rows = database.sqlite
    .prepare('SELECT CAST(idx AS TEXT) AS idx, checked FROM calendar_checks WHERE event_id = ?')
    .all(eventId) as { idx: string; checked: number }[]
  return new Map(rows.map((row) => [fromStoredIndex(row.idx), row.checked !== 0]))
}

/**
 * Return the stored breakdown for this key, or null when nothing is cached.
 *
 * The payload is decoded on the way out, so callers get the value that was
 * saved rather than JSON text.
 */
export const cachedBreakdown = <T = unknown>(
  database: CalendarDatabase,
  cacheKey: string,
): T | null => {
  const row = database.orm
    .select({ payload: calendarBreakdowns.payload })
    .from(calendarBreakdowns)
    .where(eq(calendarBreakdowns.cacheKey, cacheKey))
    .get()
  return row === undefined ? null : (JSON.parse(row.payload) as T)
}

/**
 * Store one breakdown payload under a cache key, replacing an earlier one.
 *
 * The payload is serialized here with non-ASCII text left readable, matching
 * the legacy store's `json.dumps(..., ensure_ascii=False)`.
 */
export const saveBreakdown = (
  database: CalendarDatabase,
  cacheKey: string,
  payload: unknown,
): void => {
  const text = JSON.stringify(payload)
  if (text === undefined) {
    throw new TypeError('a breakdown payload must be JSON-serializable')
  }
  database.orm
    .insert(calendarBreakdowns)
    .values({ cacheKey, payload: text })
    .onConflictDoUpdate({ target: calendarBreakdowns.cacheKey, set: { payload: text } })
    .run()
}

/** Breakdown cache retention: rows whose meeting start is this far past go. */
export const BREAKDOWN_RETENTION_MS = 30 * 24 * 60 * 60_000

/**
 * Prune stale breakdown rows. The start instant rides inside the cache key
 * (`<uid>:<startIso>:<subject>`), so rows for meetings that started more than
 * the retention window ago are dropped; future meetings and rows whose key
 * does not parse are always kept. Called on the commitment write and read
 * paths, never on a timer.
 */
export const pruneBreakdowns = (
  database: CalendarDatabase,
  now: number,
  retentionMs: number = BREAKDOWN_RETENTION_MS,
): void => {
  const cutoff = now - retentionMs
  const rows = database.orm
    .select({ cacheKey: calendarBreakdowns.cacheKey })
    .from(calendarBreakdowns)
    .all()
  for (const row of rows) {
    // The ISO start itself contains colons, so match it as a whole segment
    // after the uid rather than splitting on the next colon.
    const match = /^[^:]+:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z):/.exec(row.cacheKey)
    if (!match?.[1]) continue
    const start = Date.parse(match[1])
    if (Number.isNaN(start) || start >= cutoff) continue
    database.sqlite.prepare('DELETE FROM calendar_breakdowns WHERE cache_key = ?').run(row.cacheKey)
  }
}

/** Write one value into the calendar key/value table, replacing an earlier one. */
export const setFlag = (database: CalendarDatabase, key: string, value: string): void => {
  database.orm
    .insert(calendarMeta)
    .values({ key, value })
    .onConflictDoUpdate({ target: calendarMeta.key, set: { value } })
    .run()
}

/** Return the stored value for a key, or null when it was never set. */
export const getFlag = (database: CalendarDatabase, key: string): string | null => {
  const row = database.orm
    .select({ value: calendarMeta.value })
    .from(calendarMeta)
    .where(eq(calendarMeta.key, key))
    .get()
  return row?.value ?? null
}

/**
 * Remember the calendar file the user chose.
 *
 * Stored under one fixed key, so a new choice replaces the previous one.
 */
export const setCalendarPath = (database: CalendarDatabase, path: string): void => {
  database.orm.transaction((orm) => {
    setFlag({ ...database, orm }, CALENDAR_PATH_KEY, path)
    setFlag({ ...database, orm }, CALENDAR_CONNECTION_KEY, randomUUID())
  })
}

/** Return the chosen calendar file, or null before one is chosen. */
export const getCalendarPath = (database: CalendarDatabase): string | null =>
  getFlag(database, CALENDAR_PATH_KEY)

/**
 * Forget the chosen calendar file, leaving the other flags untouched.
 *
 * Clearing puts the widget back in its unconfigured state; the checks and the
 * breakdown cache are kept, so reconnecting the same file restores them.
 */
export const clearCalendarPath = (database: CalendarDatabase): void => {
  database.orm.transaction((orm) => {
    orm.delete(calendarMeta).where(eq(calendarMeta.key, CALENDAR_PATH_KEY)).run()
    setFlag({ ...database, orm }, CALENDAR_CONNECTION_KEY, randomUUID())
  })
}
