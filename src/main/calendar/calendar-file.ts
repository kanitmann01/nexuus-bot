import { readFileSync, statSync } from 'node:fs'

/**
 * Reads upcoming events from the calendar file the user chose (an iCalendar
 * `.ics`). Only what one view needs is understood: VEVENT, SUMMARY, DTSTART,
 * DTEND and LOCATION. Recurrence rules are not expanded, so a repeating event
 * appears once, at its master start.
 */

/** Maximum calendar file size in bytes; a calendar is small, so this is generous. */
export const MAX_CALENDAR_FILE_BYTES = 5 * 1024 * 1024

export type CalendarFileErrorCode = 'file_missing' | 'file_too_large' | 'unreadable'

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
 * A trailing `Z` is UTC; a date-only value is a calendar day (UTC midnight); a
 * floating date-time is the user's local wall clock, which is what it means on
 * the one machine this app runs on. Returns null for anything unrecognized.
 */
export const parseCalendarDate = (value: string): number | null => {
  const text = value.trim()
  const date = DATE.exec(text)
  if (date) {
    const [, year, month, day] = date
    return Date.UTC(Number(year), Number(month) - 1, Number(day))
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

/**
 * Read upcoming events from `path`.
 *
 * `now` is injected so the window is deterministic. Events that have already
 * ended are dropped, and the window runs to `horizonMs` ahead. Results are
 * sorted by start time (ties by summary) and capped at `limit`.
 */
export const readCalendarEvents = ({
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
  let content: string
  try {
    if (statSync(path).size > MAX_CALENDAR_FILE_BYTES) {
      throw new CalendarFileError('file_too_large', 'The calendar file is too large.')
    }
    content = readFileSync(path, 'utf8')
  } catch (error) {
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

  // Unfold: a newline followed by a space or tab continues the previous line.
  const lines = content
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')

  const events: CalendarEvent[] = []
  const horizonEnd = now + horizonMs
  let current: RawEvent | null = null

  const flush = (): void => {
    if (!current) return
    const event = current
    current = null
    const startsAt = event.starts === null ? null : parseCalendarDate(event.starts)
    if (startsAt === null) return
    const endsAt = event.ends === null ? null : parseCalendarDate(event.ends)
    const effectiveEnd = endsAt ?? startsAt
    if (effectiveEnd < now || startsAt > horizonEnd) return
    const summary = event.summary?.trim() || 'Untitled event'
    events.push({
      uid: event.uid?.trim() || `${startsAt}:${summary}`,
      summary,
      startsAt,
      endsAt,
      location: event.location?.trim() || null,
    })
  }

  for (const line of lines) {
    const property = splitLine(line)
    if (!property) continue
    const { name, value } = property
    if (name === 'BEGIN' && value.trim().toUpperCase() === 'VEVENT') {
      flush()
      current = { uid: null, summary: null, starts: null, ends: null, location: null }
      continue
    }
    if (name === 'END' && value.trim().toUpperCase() === 'VEVENT') {
      flush()
      continue
    }
    if (!current) continue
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
