import { statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import Database from 'better-sqlite3'
import type { WorkItem, WorkSourceId, WorkSourceState, WorkView } from '../../shared/work-view'
import { isMappedDeltaResult } from '../../shared/workbook'
import { CalendarFileError, readCalendarEvents } from '../calendar/calendar-file'
import { getCalendarPath } from '../calendar/calendar-store'
import type { DatabaseHandle } from '../database/database'
import { listInboxItems } from '../database/inbox-repository'
import { hasSnapshots } from '../database/workbook-snapshot-repository'
import { handled } from '../mail/mail-store'
import { isSampleDataSource } from '../sample-desk'
import {
  readWorkbookDelta,
  SOURCE_CHANGED_MESSAGE,
  WORKBOOK_PAUSED_MESSAGE,
  WorkbookDeltaError,
  workbookIsPaused,
  workbookReadEpoch,
} from '../workbook/workbook-delta-service'
import { workbookPath } from '../workbook/workbook-files'
import { getWorkbookMapping } from '../workbook/workbook-mapping'

/** How many pooled entries one view shows, and how many each source may offer. */
export const MAX_WORK_ITEMS = 20
const MAX_ITEMS_PER_SOURCE = 10

/** Formats decimal integer cents without converting them to a Number. */
const money = (cents: string): string => {
  if (!/^-?\d+$/.test(cents)) return cents
  const negative = cents.startsWith('-') && /[1-9]/.test(cents)
  const digits = cents.replace(/^-/, '').replace(/^0+(?=\d)/, '')
  const padded = digits.padStart(3, '0')
  return `${negative ? '-' : ''}$${padded.slice(0, -2)}.${padded.slice(-2)}`
}

/** Cuts by code point, never inside a surrogate pair. */
const truncate = (text: string, max: number): string => {
  const characters = Array.from(text)
  return characters.length <= max ? text : `${characters.slice(0, max - 1).join('')}…`
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/** How a source is named inside a sentence. */
const SOURCE_WORD: Record<WorkSourceId, string> = {
  workbook: 'the workbook',
  calendar: 'the calendar',
  mail: 'mail',
}

const parseTime = (value: string): number | null => {
  const at = Date.parse(value)
  return Number.isFinite(at) ? at : null
}

const when = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(at)

const WORKBOOK_NOTES: Record<WorkbookDeltaError['code'], string> = {
  no_data_source: 'No data folder is set.',
  source_changed: SOURCE_CHANGED_MESSAGE,
  paused: WORKBOOK_PAUSED_MESSAGE,
  file_missing: 'The workbook file was not found.',
  invalid_csv: 'The workbook could not be read.',
  file_too_large: 'The workbook is too large to read.',
  worker_failed: 'The workbook reader did not finish.',
  mapping_invalid: 'The saved sales mapping does not match the workbook.',
}

/** A read failure that a combined view tolerates; anything else is a bug. */
const tolerated = (error: unknown): boolean =>
  error instanceof WorkbookDeltaError ||
  error instanceof CalendarFileError ||
  error instanceof Database.SqliteError

interface SourceReading {
  readonly state: WorkSourceState
  readonly items: WorkItem[]
}

/**
 * A source counts as configured when there is something real behind it: a
 * workbook file or an earlier capture, a chosen calendar, or mail (the local
 * inbox store always exists). An unconfigured source still shows as
 * `unavailable` in the combined view, but readiness must not call "never set
 * up" a degradation.
 */
const sourceConfigured = (
  database: DatabaseHandle,
  dataSourcePath: string,
): Record<WorkSourceId, boolean> => {
  let workbook = true
  try {
    workbook = hasSnapshots(database, resolve(dataSourcePath))
  } catch {
    // A broken database is degradation, not "never set up".
    workbook = true
  }
  if (!workbook) {
    try {
      if (!workbookIsPaused(workbookReadEpoch(database))) {
        const mapping = getWorkbookMapping(database, dataSourcePath)
        const path = mapping !== null ? mapping.filePath : workbookPath(dataSourcePath)
        workbook = statSync(path).isFile()
      }
    } catch {
      workbook = false
    }
  }
  let calendar = true
  try {
    calendar = getCalendarPath(database) !== null
  } catch {
    calendar = true
  }
  return { workbook, calendar, mail: true }
}

/** The plain note a source shows when it fails for a reason it did not name. */
const UNREADABLE_NOTE: Record<WorkSourceId, string> = {
  workbook: 'The workbook could not be read.',
  calendar: 'The calendar could not be read.',
  mail: 'Mail could not be read.',
}

/**
 * Reads one source so that it can fail alone. A reader already turns known
 * local failures into an unavailable state; anything left is unexpected, and
 * is still kept to this source - logged for diagnosis, shown as unavailable -
 * so one broken source never blanks the other two.
 */
const isolate = async (
  id: WorkSourceId,
  read: () => SourceReading | Promise<SourceReading>,
): Promise<SourceReading> => {
  try {
    return await read()
  } catch (error) {
    // One line, name and code only: a source error object can carry cell
    // values or paths that must never reach a log.
    const name = error instanceof Error ? error.name : 'unknown'
    const code =
      error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : ''
    console.error(`[work-view] ${id} could not be read (${name}${code ? ` ${code}` : ''})`)
    return {
      state: { id, status: 'unavailable', count: 0, note: UNREADABLE_NOTE[id] },
      items: [],
    }
  }
}

const currentWorkbookEpoch = (database: DatabaseHandle): string | null => {
  try {
    return workbookReadEpoch(database)
  } catch {
    return null
  }
}

const readWorkbook = async (
  database: DatabaseHandle,
  dataSourcePath: string,
  now: number,
): Promise<SourceReading> => {
  try {
    const result = await readWorkbookDelta({ db: database, dataSourcePath, now, readOnly: true })
    if (result.status === 'no-baseline') {
      return {
        state: {
          id: 'workbook',
          status: 'quiet',
          count: 0,
          note: 'First look: no earlier workbook snapshot.',
        },
        items: [],
      }
    }
    const mappedTitle = (row: { deal: { display: string }; stage: { display: string } }): string =>
      [row.deal.display, row.stage.display]
        .map((value) => value.trim())
        .filter(Boolean)
        .join(' · ')
    const rows: WorkItem[] = isMappedDeltaResult(result)
      ? [
          ...result.delta.changed.map(({ before, after }, index) => ({
            key: `workbook:changed:${after.deal.display}:${after.close.display}:${index}`,
            source: 'workbook' as const,
            title: mappedTitle(after),
            detail: `Changed · ${before.amount.display} → ${after.amount.display} · ${after.region.display}`,
            at: parseTime(after.close.display),
            endsAt: null,
            allDay: false,
          })),
          ...result.delta.added.map((row, index) => ({
            key: `workbook:added:${row.deal.display}:${row.close.display}:${index}`,
            source: 'workbook' as const,
            title: mappedTitle(row),
            detail: `Added · ${row.region.display} · ${row.amount.display} · closes ${row.close.display}`,
            at: parseTime(row.close.display),
            endsAt: null,
            allDay: false,
          })),
          ...result.delta.removed.map((row, index) => ({
            key: `workbook:removed:${row.deal.display}:${row.close.display}:${index}`,
            source: 'workbook' as const,
            title: mappedTitle(row),
            detail: `Removed · ${row.region.display} · ${row.amount.display}`,
            at: parseTime(row.close.display),
            endsAt: null,
            allDay: false,
          })),
        ]
      : [
          ...result.delta.changed.map(({ before, after }) => ({
            key: `workbook:changed:${after.id}`,
            source: 'workbook' as const,
            title: `${after.id} · ${after.text}`,
            detail: `Changed · ${money(before.amountCents)} → ${money(after.amountCents)}`,
            at: parseTime(after.updatedAt),
            endsAt: null,
            allDay: false,
          })),
          ...result.delta.added.map((row) => ({
            key: `workbook:added:${row.id}`,
            source: 'workbook' as const,
            title: `${row.id} · ${row.text}`,
            detail: `Added · ${money(row.amountCents)}`,
            at: parseTime(row.updatedAt),
            endsAt: null,
            allDay: false,
          })),
          ...result.delta.removed.map((row) => ({
            key: `workbook:removed:${row.id}`,
            source: 'workbook' as const,
            title: `${row.id} · ${row.text}`,
            detail: `Removed · ${money(row.amountCents)}`,
            at: parseTime(row.updatedAt),
            endsAt: null,
            allDay: false,
          })),
        ]
    const count =
      result.delta.added.length + result.delta.changed.length + result.delta.removed.length
    const note =
      count === 0
        ? result.windowCovered
          ? 'No workbook changes in the last 24 hours.'
          : 'No workbook changes since the last look.'
        : `${plural(count, 'workbook change')}.`
    return {
      state: { id: 'workbook', status: count === 0 ? 'quiet' : 'ready', count, note },
      items: rows,
    }
  } catch (error) {
    if (!tolerated(error)) throw error
    const note =
      error instanceof WorkbookDeltaError ? WORKBOOK_NOTES[error.code] : UNREADABLE_NOTE.workbook
    const status =
      error instanceof WorkbookDeltaError && error.code === 'paused' ? 'paused' : 'unavailable'
    return { state: { id: 'workbook', status, count: 0, note }, items: [] }
  }
}

const readCalendar = async (database: DatabaseHandle, now: number): Promise<SourceReading> => {
  try {
    const path = getCalendarPath(database)
    if (path === null) {
      return {
        state: {
          id: 'calendar',
          status: 'unavailable',
          count: 0,
          note: 'No calendar is connected.',
        },
        items: [],
      }
    }
    const events = await readCalendarEvents({ path, now })
    const items: WorkItem[] = events.map((event) => ({
      key: `calendar:${event.uid}`,
      source: 'calendar' as const,
      title: event.summary,
      detail: event.allDay
        ? (event.location ?? '')
        : `${when(event.startsAt)}${event.location ? ` · ${event.location}` : ''}`,
      at: event.startsAt,
      endsAt: event.endsAt,
      allDay: event.allDay,
    }))
    return {
      state: {
        id: 'calendar',
        status: events.length === 0 ? 'quiet' : 'ready',
        count: events.length,
        note:
          events.length === 0
            ? `Nothing on ${basename(path)} in the next 7 days.`
            : `${plural(events.length, 'calendar event')} ahead.`,
      },
      items,
    }
  } catch (error) {
    if (!tolerated(error)) throw error
    const note = error instanceof CalendarFileError ? error.message : UNREADABLE_NOTE.calendar
    return { state: { id: 'calendar', status: 'unavailable', count: 0, note }, items: [] }
  }
}

const readMail = (database: DatabaseHandle): SourceReading => {
  try {
    // The mail store keeps which threads are handled; messages themselves are
    // re-read from their source. A handled thread's entries stay off the desk.
    const handledThreads = handled(database)
    const unreadItems = listInboxItems(database).filter((item) => !item.read)
    const unread = unreadItems.filter(
      (item) => !handledThreads.has(item.id) && !handledThreads.has(item.source),
    )
    const setAside = unreadItems.length - unread.length
    const items: WorkItem[] = unread.map((item) => ({
      key: `mail:${item.id}`,
      source: 'mail' as const,
      title: item.title,
      detail: truncate(item.body, 140),
      at: item.receivedAt,
      endsAt: null,
      allDay: false,
    }))
    const aside = setAside === 0 ? '' : ` ${plural(setAside, 'handled thread')} set aside.`
    return {
      state: {
        id: 'mail',
        status: unread.length === 0 ? 'quiet' : 'ready',
        count: unread.length,
        note: `${unread.length === 0 ? 'No unread messages.' : `${plural(unread.length, 'unread message')}.`}${aside}`,
      },
      items,
    }
  } catch (error) {
    if (!tolerated(error)) throw error
    return {
      state: { id: 'mail', status: 'unavailable', count: 0, note: UNREADABLE_NOTE.mail },
      items: [],
    }
  }
}

/**
 * Pools the workbook, calendar and mail into one view.
 *
 * Every source is read in isolation: one failing source becomes a visible
 * `unavailable` state and never hides the others. Entries are ordered by how
 * close they are to now - the newest past entry and the soonest upcoming event
 * first - then capped per source and overall, so the view stays a glance rather
 * than a list of everything.
 */
export const composeWorkView = async ({
  database,
  dataSourcePath,
  now,
}: {
  database: DatabaseHandle
  dataSourcePath: string
  now: number
}): Promise<WorkView> => {
  const workbookEpoch = currentWorkbookEpoch(database)
  const readings = await Promise.all([
    isolate('workbook', () => readWorkbook(database, dataSourcePath, now)),
    isolate('calendar', () => readCalendar(database, now)),
    isolate('mail', () => readMail(database)),
  ])
  // Calendar I/O may outlast the workbook. Its rows were valid when read,
  // but must not reach the renderer if the owner paused in the meantime.
  const latestEpoch = currentWorkbookEpoch(database)
  if (latestEpoch === null || latestEpoch !== workbookEpoch) {
    const paused = latestEpoch !== null && workbookIsPaused(latestEpoch)
    readings[0] = {
      state: {
        id: 'workbook',
        status: paused ? 'paused' : 'unavailable',
        count: 0,
        note: paused ? WORKBOOK_PAUSED_MESSAGE : SOURCE_CHANGED_MESSAGE,
      },
      items: [],
    }
  }
  const configured = sourceConfigured(database, dataSourcePath)
  const sources = readings.map((reading) => ({
    ...reading.state,
    configured: configured[reading.state.id],
  }))
  // An ongoing event is ranked by when it ends, not when it started, so one that
  // began hours ago does not sink below later events.
  const anchor = (item: WorkItem): number | null =>
    item.at === null
      ? null
      : item.endsAt !== null && item.at <= now && item.endsAt >= now
        ? item.endsAt
        : item.at
  const distance = (item: WorkItem): number => Math.abs((anchor(item) ?? now) - now)
  const sorted = readings
    .flatMap((reading) => reading.items)
    .sort((a, b) => {
      if (a.at === null && b.at === null) return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
      if (a.at === null) return 1
      if (b.at === null) return -1
      return distance(a) - distance(b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    })
  // Cut only after the sort, so a source's newer rows can never be dropped first.
  const perSource = new Map<WorkSourceId, number>()
  const items: WorkItem[] = []
  for (const item of sorted) {
    const used = perSource.get(item.source) ?? 0
    if (used >= MAX_ITEMS_PER_SOURCE) continue
    perSource.set(item.source, used + 1)
    items.push(item)
    if (items.length === MAX_WORK_ITEMS) break
  }
  const ready = sources.filter((source) => source.status === 'ready')
  const missing = sources.filter((source) => source.status === 'unavailable')
  const total = ready.reduce((sum, source) => sum + source.count, 0)
  const lead =
    total === 0
      ? 'Nothing is waiting.'
      : `${plural(total, 'thing')} waiting across ${plural(ready.length, 'source')}.`
  const names = missing.map((source) => SOURCE_WORD[source.id]).join(' and ')
  const clause = `${names} ${missing.length === 1 ? 'is' : 'are'} not available, so this is partial.`
  const partial = missing.length === 0 ? '' : ` ${clause[0]?.toUpperCase()}${clause.slice(1)}`
  const note = `${lead}${partial}`
  // The one sample flag every surface reads: set only when the stored sample
  // folder is the folder this view actually read (never the flag alone). A
  // broken settings read degrades to "not sample", matching sourceConfigured.
  let sample = false
  try {
    sample = isSampleDataSource(database, dataSourcePath)
  } catch {
    sample = false
  }
  return { generatedAt: now, note, sources, items, sample }
}
