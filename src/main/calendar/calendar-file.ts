import { readFileSync, statSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'

/**
 * Reads upcoming events from the calendar file the user chose (an iCalendar
 * `.ics`). Only what one view needs is understood: VEVENT, SUMMARY, DTSTART,
 * DTEND and LOCATION. Recurrence rules are not expanded, so a repeating event
 * appears once, at its master start. Nested components (a VALARM inside a
 * VEVENT) are skipped whole, so their properties never overwrite the event's.
 */

/** Maximum calendar file size in bytes; a calendar is small, so this is generous. */
export const MAX_CALENDAR_FILE_BYTES = 5 * 1024 * 1024

export type CalendarFileErrorCode = 'file_missing' | 'file_too_large' | 'no_events' | 'unreadable'

export class CalendarFileError extends Error {
  constructor(
    readonly code: CalendarFileErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'CalendarFileError'
  }
}

export interface CalendarEvent {
  readonly uid: string
  readonly summary: string
  readonly startsAt: number
  readonly endsAt: number | null
  readonly location: string | null
  /** True when DTSTART was a date, not a time. */
  readonly allDay: boolean
}

const ONE_DAY_MS = 86_400_000

/** Undo iCalendar TEXT escaping (`\\n`, `\\,`, `\\;`, `\\\\`). */
const decodeText = (value: string): string =>
  value.replace(/\\([\\;,nN])/g, (_match, escaped: string) =>
    escaped === 'n' || escaped === 'N' ? '\n' : escaped,
  )

const DATE = /^(\d{4})(\d{2})(\d{2})$/
const DATE_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/

/**
 * Parse an iCalendar date or date-time to UTC epoch milliseconds.
 *
 * A trailing `Z` is UTC; a date-only value is a whole calendar day, read as the
 * user's local midnight so an all-day event lasts through its local day; a
 * floating date-time is the user's local wall clock, which is what it means on
 * the one machine this app runs on. A TZID parameter is not applied yet; times
 * are read as UTC (trailing Z) or the local wall clock. Returns null for
 * anything unrecognized.
 */
export const parseCalendarDate = (value: string): number | null => {
  const text = value.trim()
  const date = DATE.exec(text)
  if (date) {
    const [, year, month, day] = date
    return new Date(Number(year), Number(month) - 1, Number(day)).getTime()
  }
  const dateTime = DATE_TIME.exec(text)
  if (!dateTime) return null
  const [, year, month, day, hour, minute, second, utc] = dateTime
  const parts = [year, month, day, hour, minute, second].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  if (utc === 'Z') {
    return Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5])
  }
  return new Date(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5]).getTime()
}

/** The next local midnight after a local-midnight timestamp, across DST too. */
const nextLocalMidnight = (at: number): number => {
  const date = new Date(at)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime()
}

interface RawEvent {
  uid: string | null
  summary: string | null
  starts: string | null
  ends: string | null
  location: string | null
}

/** The property name and value of one content line (`NAME;PARAM=x:value`). */
const splitLine = (line: string): { name: string; value: string } | null => {
  const colon = line.indexOf(':')
  if (colon <= 0) return null
  const head = line.slice(0, colon)
  const name = (head.split(';', 1)[0] ?? '').toUpperCase()
  return name ? { name, value: line.slice(colon + 1) } : null
}

interface CalendarBounds {
  readonly now: number
  readonly horizonMs: number
  readonly limit: number
}

/** The pure part: parse already-read text into the bounded upcoming list. */
const parseCalendarEvents = (
  content: string,
  { now, horizonMs, limit }: CalendarBounds,
): CalendarEvent[] => {
  // A UTF-8 BOM is not part of the first property name; drop it before unfolding.
  const text = content.replace(/^\uFEFF/, '')
  // Unfold: a newline followed by a space or tab continues the previous line.
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')

  const events: CalendarEvent[] = []
  const horizonEnd = now + horizonMs
  let current: RawEvent | null = null
  let nested = 0

  const flush = (): void => {
    if (!current) return
    const event = current
    current = null
    const startsRaw = event.starts?.trim() ?? null
    const startsAt = startsRaw === null ? null : parseCalendarDate(startsRaw)
    if (startsAt === null) return
    let endsAt = event.ends === null ? null : parseCalendarDate(event.ends)
    // A whole-day event with no end lasts until the next local midnight.
    if (endsAt === null && startsRaw !== null && DATE.test(startsRaw)) {
      endsAt = nextLocalMidnight(startsAt)
    }
    const effectiveEnd = endsAt ?? startsAt
    if (effectiveEnd < now || startsAt > horizonEnd) return
    const summary = event.summary?.trim() || 'Untitled event'
    events.push({
      uid: event.uid?.trim() || `${startsAt}:${summary}`,
      summary,
      startsAt,
      endsAt,
      location: event.location?.trim() || null,
      allDay: startsRaw !== null && DATE.test(startsRaw),
    })
  }

  for (const line of lines) {
    const property = splitLine(line)
    if (!property) continue
    const { name, value } = property
    const component = value.trim().toUpperCase()
    if (name === 'BEGIN') {
      if (component === 'VEVENT' && nested === 0) {
        flush()
        current = { uid: null, summary: null, starts: null, ends: null, location: null }
      } else if (current) {
        nested++
      }
      continue
    }
    if (name === 'END') {
      if (nested > 0) {
        nested--
      } else if (component === 'VEVENT') {
        flush()
      }
      continue
    }
    if (!current || nested > 0) continue
    switch (name) {
      case 'UID':
        current.uid = value
        break
      case 'SUMMARY':
        current.summary = decodeText(value)
        break
      case 'DTSTART':
        current.starts = value
        break
      case 'DTEND':
        current.ends = value
        break
      case 'LOCATION':
        current.location = decodeText(value)
        break
    }
  }
  // A truncated file may end inside an event: keep what was fully read.
  flush()

  return events
    .sort(
      (a, b) =>
        a.startsAt - b.startsAt || (a.summary < b.summary ? -1 : a.summary > b.summary ? 1 : 0),
    )
    .slice(0, limit)
}

/** Turn a filesystem failure into the typed error a caller can show. */
const calendarReadError = (error: unknown): never => {
  if (error instanceof CalendarFileError) throw error
  if (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR')
  ) {
    throw new CalendarFileError('file_missing', 'The calendar file was not found.')
  }
  throw new CalendarFileError('unreadable', 'The calendar file could not be read.')
}

/**
 * Read upcoming events from `path` off the main thread.
 *
 * `now` is injected so the window is deterministic. Events that have already
 * ended are dropped, and the window runs to `horizonMs` ahead. Results are
 * sorted by start time (ties by summary) and capped at `limit`.
 */
export const readCalendarEvents = async ({
  path,
  now,
  horizonMs = 7 * ONE_DAY_MS,
  limit = 50,
}: {
  path: string
  now: number
  horizonMs?: number
  limit?: number
}): Promise<CalendarEvent[]> => {
  let content = ''
  try {
    if ((await stat(path)).size > MAX_CALENDAR_FILE_BYTES) {
      throw new CalendarFileError('file_too_large', 'The calendar file is too large.')
    }
    content = await readFile(path, 'utf8')
  } catch (error) {
    calendarReadError(error)
  }
  return parseCalendarEvents(content, { now, horizonMs, limit })
}

/**
 * The blocking twin, for the ask path that already gathers its context
 * synchronously (it parses the workbook CSV on the same thread). New
 * main-process surfaces should use `readCalendarEvents`.
 */
export const readCalendarEventsSync = ({
  path,
  now,
  horizonMs = 7 * ONE_DAY_MS,
  limit = 50,
}: {
  path: string
  now: number
  horizonMs?: number
  limit?: number
}): CalendarEvent[] => {
  let content = ''
  try {
    if (statSync(path).size > MAX_CALENDAR_FILE_BYTES) {
      throw new CalendarFileError('file_too_large', 'The calendar file is too large.')
    }
    content = readFileSync(path, 'utf8')
  } catch (error) {
    calendarReadError(error)
  }
  return parseCalendarEvents(content, { now, horizonMs, limit })
}

/**
 * Check that a chosen file is an iCalendar before anything is stored.
 *
 * Same size cap and typed errors as the reader, plus `no_events` when the text
 * has no VCALENDAR or no VEVENT component: a calendar whose events are all in
 * the past is legitimately empty on screen, but a file with no event block at
 * all is not a calendar. Component names are normalised exactly as the parser
 * does (the name before any parameters, upper-cased).
 */
export const validateCalendarFile = async (path: string): Promise<void> => {
  let content = ''
  try {
    if ((await stat(path)).size > MAX_CALENDAR_FILE_BYTES) {
      throw new CalendarFileError('file_too_large', 'The calendar file is too large.')
    }
    content = await readFile(path, 'utf8')
  } catch (error) {
    calendarReadError(error)
  }
  const lines = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
  const hasComponent = (component: string): boolean =>
    lines.some((line) => {
      const colon = line.indexOf(':')
      if (colon <= 0) return false
      const name = (line.slice(0, colon).split(';', 1)[0] ?? '').toUpperCase()
      return (
        name === 'BEGIN' &&
        line
          .slice(colon + 1)
          .trim()
          .toUpperCase() === component
      )
    })
  if (!hasComponent('VCALENDAR') || !hasComponent('VEVENT')) {
    throw new CalendarFileError(
      'no_events',
      'This file is not an iCalendar file with any events. Choose a .ics file with at least one event.',
    )
  }
}
