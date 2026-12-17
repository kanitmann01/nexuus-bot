import { readFileSync, statSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import {
  type CalendarSourceKind,
  MAX_ATTENDEE_COUNT,
  MAX_ATTENDEE_NAME_LENGTH,
  MAX_ATTENDEE_NAMES,
} from '../../shared/calendar'

/**
 * Reads upcoming events from the calendar file the user chose, either an
 * iCalendar `.ics` or a calendar flow `.json` (`generatedAt` plus `events[]`).
 * Only what one view needs is understood. Recurrence rules are not expanded,
 * so a repeating event appears once, at its master start. Nested components
 * (a VALARM inside a VEVENT) are skipped whole, so their properties never
 * overwrite the event's. Attendee counts and names are bounded here, at the
 * parse boundary, so nothing downstream has to trust the file.
 */

/** Maximum calendar file size in bytes; a calendar is small, so this is generous. */
export const MAX_CALENDAR_FILE_BYTES = 5 * 1024 * 1024

export type CalendarFileErrorCode =
  | 'file_missing'
  | 'file_too_large'
  | 'no_events'
  | 'unreadable'
  // Structural refusal from the validated reader the freshness watcher uses:
  // the bytes parsed (or never were a calendar at all) and no later sync of
  // the same file content can fix the shape. Distinct from 'unreadable',
  // which the validated reader reserves for JSON parse errors (a truncated
  // mid-sync write) and other transient read failures.
  | 'malformed'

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
  /** True when the start was a date, not a time. */
  readonly allDay: boolean
  /** How many attendees the file named, bounded; 0 when it named none. */
  readonly attendees: number
  /** Attendee display names the file carried, bounded; empty when none. */
  readonly attendeeNames: readonly string[]
}

// Private parser provenance, never an enumerable field on a renderer event.
const explicitReviewEvents = new WeakSet<CalendarEvent>()
export const isExplicitCalendarOccurrence = (event: CalendarEvent): boolean =>
  explicitReviewEvents.has(event)

/** One read calendar file: its bounded upcoming events plus source facts. */
export interface CalendarDocument {
  readonly events: CalendarEvent[]
  /** When the file said it was generated (epoch ms); null when it did not say. */
  readonly generatedAt: number | null
  readonly sourceKind: CalendarSourceKind
}

const explicitFlowGenerations = new WeakSet<CalendarDocument>()
export const hasExplicitFlowGeneration = (document: CalendarDocument): boolean =>
  explicitFlowGenerations.has(document)
const completeIcsDocuments = new WeakSet<CalendarDocument>()
export const hasCompleteIcsContainer = (document: CalendarDocument): boolean =>
  completeIcsDocuments.has(document)

/** The plain refusal every not-a-calendar pick shares. */
export const CALENDAR_FILE_INVALID_REASON =
  'This file is not an iCalendar file with any events, and not a calendar flow file with any events. Choose an .ics file or a flow .json file with at least one event.'

const ONE_DAY_MS = 86_400_000

/** Trim, drop blanks, then cap the count and each name's length. */
const boundAttendeeNames = (names: readonly string[]): string[] =>
  names
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
    .slice(0, MAX_ATTENDEE_NAMES)
    .map((name) => name.slice(0, MAX_ATTENDEE_NAME_LENGTH))

/** Clamp any raw attendee count into the bounded range. */
const boundAttendeeCount = (raw: number): number =>
  Number.isFinite(raw) ? Math.min(MAX_ATTENDEE_COUNT, Math.max(0, Math.trunc(raw))) : 0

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

const FLOW_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
// Fractions accept 1-9 digits: Power Automate utcNow() writes 7 by default
// (yyyy-MM-ddTHH:mm:ss.fffffffK), and anything past milliseconds is truncated.
const FLOW_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/

export interface FlowTimestamp {
  readonly at: number
  readonly allDay: boolean
}

/**
 * Parse one flow timestamp. A trailing `Z` is UTC, a numeric offset is
 * honoured, a naive date-time is the user's local wall clock, and a date-only
 * value is a whole local day. Anything else is null, never a guess.
 */
export const parseFlowTimestamp = (value: unknown): FlowTimestamp | null => {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const date = FLOW_DATE.exec(text)
  if (date) {
    const [, year, month, day] = date
    const at = new Date(Number(year), Number(month) - 1, Number(day)).getTime()
    return Number.isNaN(at) ? null : { at, allDay: true }
  }
  const dateTime = FLOW_DATE_TIME.exec(text)
  if (!dateTime) return null
  const [, year, month, day, hour, minute, second, fraction, zone] = dateTime
  const parts = [year, month, day, hour, minute].map(Number)
  const seconds = second === undefined ? 0 : Number(second)
  const millis = fraction === undefined ? 0 : Number(fraction.slice(0, 3).padEnd(3, '0'))
  const ranges: readonly (readonly [number, number])[] = [
    [1, 12],
    [1, 31],
    [0, 23],
    [0, 59],
    [0, 59],
  ]
  const values = [parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 0, parts[4] ?? 0, seconds]
  if (
    values.some(
      (entry, index) => entry < (ranges[index]?.[0] ?? 0) || entry > (ranges[index]?.[1] ?? 0),
    )
  ) {
    return null
  }
  if (zone === 'Z' || zone === undefined) {
    const utc = Date.UTC(
      parts[0] ?? 0,
      (parts[1] ?? 1) - 1,
      parts[2] ?? 1,
      parts[3] ?? 0,
      parts[4] ?? 0,
      seconds,
      millis,
    )
    if (zone === 'Z') return { at: utc, allDay: false }
    const local = new Date(
      parts[0] ?? 0,
      (parts[1] ?? 1) - 1,
      parts[2] ?? 1,
      parts[3] ?? 0,
      parts[4] ?? 0,
      seconds,
      millis,
    ).getTime()
    return Number.isNaN(local) ? null : { at: local, allDay: false }
  }
  const offset = /^([+-])(\d{2}):?(\d{2})$/.exec(zone)
  if (!offset) return null
  const sign = offset[1] === '-' ? -1 : 1
  const shift = sign * ((Number(offset[2]) * 60 + Number(offset[3])) * 60_000)
  const at =
    Date.UTC(
      parts[0] ?? 0,
      (parts[1] ?? 1) - 1,
      parts[2] ?? 1,
      parts[3] ?? 0,
      parts[4] ?? 0,
      seconds,
      millis,
    ) - shift
  return { at, allDay: false }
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
  status: string | null
  /** One entry per ATTENDEE line: its CN name, or '' when it carried none. */
  attendees: string[]
}

/** The name, parameters and value of one content line (`NAME;PARAM=x:value`). */
const splitLine = (line: string): { name: string; params: string[]; value: string } | null => {
  const colon = line.indexOf(':')
  if (colon <= 0) return null
  const head = line.slice(0, colon)
  const segments = head.split(';')
  const name = (segments[0] ?? '').toUpperCase()
  return name ? { name, params: segments.slice(1), value: line.slice(colon + 1) } : null
}

/** The CN display name from ATTENDEE parameters, quotes stripped, or ''. */
const attendeeName = (params: readonly string[]): string => {
  for (const param of params) {
    const equals = param.indexOf('=')
    if (equals <= 0) continue
    if (param.slice(0, equals).trim().toUpperCase() !== 'CN') continue
    const raw = param.slice(equals + 1).trim()
    const unquoted =
      raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2 ? raw.slice(1, -1) : raw
    return decodeText(unquoted).trim()
  }
  return ''
}

interface CalendarBounds {
  readonly now: number
  readonly horizonMs: number
  readonly limit: number
}

const sortAndCap = (events: CalendarEvent[], limit: number): CalendarEvent[] =>
  events
    .sort(
      (a, b) =>
        a.startsAt - b.startsAt || (a.summary < b.summary ? -1 : a.summary > b.summary ? 1 : 0),
    )
    .slice(0, limit)

// Exact follow-through never binds floating time, all-day dates, rolled dates,
// or an offset the ordinary display parser can normalize permissively.
const validWallTime = (parts: RegExpExecArray): boolean => {
  const [year, month, day, hour, minute, second] = parts
    .slice(1, 7)
    .map((part) => Number(part ?? 0))
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  )
    return false
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  return (
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59
  )
}

const absoluteIcsDate = (value: string | null): boolean => {
  const parts =
    value === null ? null : /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value.trim())
  return parts !== null && validWallTime(parts)
}

const absoluteFlowDate = (value: unknown): boolean => {
  if (typeof value !== 'string') return false
  const parts = FLOW_DATE_TIME.exec(value.trim())
  const zone = parts?.[8]
  if (!parts || !zone || !validWallTime(parts)) return false
  return zone === 'Z' || (Number(zone.slice(1, 3)) <= 23 && Number(zone.slice(-2)) <= 59)
}

/** The pure iCalendar part: parse already-read text into a bounded document. */
const parseIcsDocument = (
  content: string,
  { now, horizonMs, limit }: CalendarBounds,
): CalendarDocument => {
  // A UTF-8 BOM is not part of the first property name; drop it before unfolding.
  const text = content.replace(/^\uFEFF/, '')
  // Unfold: a newline followed by a space or tab continues the previous line.
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')

  const events: CalendarEvent[] = []
  const stamps: number[] = []
  const horizonEnd = now + horizonMs
  let current: RawEvent | null = null
  let nested = 0
  const components: string[] = []
  const cancellation = lines.some((line) => /^METHOD:CANCEL\s*$/i.test(line))
  const reviewCandidates: CalendarEvent[] = []
  const ambiguousUids = new Set<string>()
  const identityFields = new Set(['UID', 'DTSTART', 'DTEND', 'STATUS', 'SUMMARY'])
  const recurrenceFields = new Set(['RRULE', 'RDATE', 'EXDATE', 'EXRULE', 'RECURRENCE-ID'])
  const seen = new Set<string>()
  const eventUids = new Set<string>()
  let blockedEvent = false
  let sawRoot = false
  let closedRoot = false
  let malformedRoot = false

  const flush = (complete = false): void => {
    if (!current) return
    const event = current
    current = null
    if (blockedEvent) {
      for (const uid of eventUids) ambiguousUids.add(uid)
    }
    const startsRaw = event.starts?.trim() ?? null
    const startsAt = startsRaw === null ? null : parseCalendarDate(startsRaw)
    if (startsAt === null) return
    let endsAt = event.ends === null ? null : parseCalendarDate(event.ends)
    // A whole-day event with no end lasts until the next local midnight.
    if (endsAt === null && startsRaw !== null && DATE.test(startsRaw)) {
      endsAt = nextLocalMidnight(startsAt)
    }
    const effectiveEnd = endsAt ?? startsAt
    // A cancelled meeting is not a meeting: it never reaches any surface.
    if (event.status?.trim().toUpperCase() === 'CANCELLED') return
    if (effectiveEnd < now || startsAt > horizonEnd) return
    const summary = event.summary?.trim() || 'Untitled event'
    const occurrence: CalendarEvent = {
      uid: event.uid?.trim() || `${startsAt}:${summary}`,
      summary,
      startsAt,
      endsAt,
      location: event.location?.trim() || null,
      allDay: startsRaw !== null && DATE.test(startsRaw),
      attendees: boundAttendeeCount(event.attendees.length),
      attendeeNames: boundAttendeeNames(event.attendees),
    }
    if (
      complete &&
      !cancellation &&
      !blockedEvent &&
      event.uid?.trim() &&
      absoluteIcsDate(startsRaw) &&
      (event.ends === null || absoluteIcsDate(event.ends))
    )
      reviewCandidates.push(occurrence)
    events.push(occurrence)
  }

  for (const line of lines) {
    const property = splitLine(line)
    if (!property) continue
    const { name, params, value } = property
    const component = value.trim().toUpperCase()
    if (name === 'BEGIN') {
      if (component === 'VCALENDAR') {
        if (sawRoot || components.length !== 0) malformedRoot = true
        sawRoot = true
      }
      components.push(component)
      if (component === 'VEVENT' && nested === 0) {
        flush()
        seen.clear()
        eventUids.clear()
        blockedEvent = false
        current = {
          uid: null,
          summary: null,
          starts: null,
          ends: null,
          location: null,
          status: null,
          attendees: [],
        }
      } else if (current) {
        nested++
      }
      continue
    }
    if (name === 'END') {
      const complete =
        component === 'VEVENT' &&
        components.length === 2 &&
        components[0] === 'VCALENDAR' &&
        components[1] === 'VEVENT'
      if (component === 'VCALENDAR' && components.length === 1 && components[0] === component) {
        closedRoot = true
      }
      const wasInRoot = components.includes('VCALENDAR')
      if (components.pop() !== component) {
        if (wasInRoot || component === 'VCALENDAR') malformedRoot = true
        components.length = 0
      }
      if (nested > 0) {
        nested--
      } else if (component === 'VEVENT') {
        flush(complete)
      }
      continue
    }
    if (name === 'DTSTAMP') {
      const stamp = parseCalendarDate(value.trim())
      if (stamp !== null) stamps.push(stamp)
      continue
    }
    if (!current || nested > 0) continue
    if (name === 'UID' && value.trim()) eventUids.add(value.trim())
    if (identityFields.has(name)) {
      if (seen.has(name)) blockedEvent = true
      seen.add(name)
    }
    if (
      recurrenceFields.has(name) ||
      ((name === 'DTSTART' || name === 'DTEND') &&
        params.some((param) => /^(?:TZID\s*=|VALUE\s*=\s*(?!DATE-TIME\s*$))/i.test(param)))
    )
      blockedEvent = true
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
      case 'STATUS':
        current.status = value
        break
      case 'ATTENDEE':
        current.attendees = [...current.attendees, attendeeName(params)]
        break
    }
  }
  // A truncated file may end inside an event: keep what was fully read.
  flush()
  const document: CalendarDocument = {
    events: sortAndCap(events, limit),
    generatedAt: stamps.length > 0 ? Math.max(...stamps) : null,
    sourceKind: 'ics',
  }
  if (closedRoot && !malformedRoot) {
    completeIcsDocuments.add(document)
    for (const event of reviewCandidates) {
      if (!ambiguousUids.has(event.uid)) explicitReviewEvents.add(event)
    }
  }
  return document
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Attendees from a flow value: a count, a name list, or nothing usable. */
const parseFlowAttendees = (raw: unknown): { readonly count: number; readonly names: string[] } => {
  if (Array.isArray(raw)) {
    const names = raw
      .filter(
        (entry): entry is string | number => typeof entry === 'string' || typeof entry === 'number',
      )
      .map((entry) => String(entry))
    const kept = names.map((name) => name.trim()).filter((name) => name.length > 0)
    return { count: boundAttendeeCount(kept.length), names: boundAttendeeNames(kept) }
  }
  if (typeof raw === 'number') return { count: boundAttendeeCount(raw), names: [] }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    return { count: boundAttendeeCount(Number(raw.trim())), names: [] }
  }
  return { count: 0, names: [] }
}

const flowText = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''

/** One flow entry as a readable event, or null when it has no readable start. */
const flowEvent = (item: unknown): CalendarEvent | null => {
  if (!isRecord(item)) return null
  const start = parseFlowTimestamp(item.start ?? item.startsAt)
  if (start === null) return null
  const endParsed = parseFlowTimestamp(item.end ?? item.endsAt)
  let endsAt = endParsed?.at ?? null
  if (endsAt === null && start.allDay) endsAt = nextLocalMidnight(start.at)
  const summary = flowText(item.subject ?? item.summary) || 'Untitled event'
  const attendees = parseFlowAttendees(item.attendees ?? item.attendeeNames ?? item.attendee_names)
  const explicitUid = flowText(item.id ?? item.uid)
  const uid = explicitUid || `${start.at}:${summary}`
  const occurrence: CalendarEvent = {
    uid,
    summary,
    startsAt: start.at,
    endsAt,
    location: flowText(item.location) || null,
    allDay: start.allDay,
    attendees: attendees.count,
    attendeeNames: attendees.names,
  }
  const end = item.end ?? item.endsAt
  if (
    explicitUid &&
    absoluteFlowDate(item.start ?? item.startsAt) &&
    (end === undefined || end === null || absoluteFlowDate(end)) &&
    ![item.cancelled, item.canceled, item.isCancelled, item.isCanceled].some(
      (flag) => flag === true || flag === 'true',
    ) &&
    !['cancelled', 'canceled'].includes(flowText(item.status).toLowerCase())
  )
    explicitReviewEvents.add(occurrence)
  return occurrence
}

/** The raw flow entries, or a typed unreadable error when the shape is wrong. */
const flowEntries = (parsed: unknown): unknown[] => {
  if (!isRecord(parsed) || !Array.isArray(parsed.events)) {
    throw new CalendarFileError(
      'unreadable',
      'The calendar file could not be read as a calendar flow file.',
    )
  }
  return parsed.events
}

/** Parse an already-read flow JSON text into a bounded document. */
const parseFlowDocument = (
  content: string,
  { now, horizonMs, limit }: CalendarBounds,
): CalendarDocument => {
  let parsed: unknown
  try {
    parsed = JSON.parse(content.replace(/^\uFEFF/, ''))
  } catch {
    throw new CalendarFileError(
      'unreadable',
      'The calendar file could not be read as a calendar flow file.',
    )
  }
  const entries = flowEntries(parsed)
  const generatedAt = isRecord(parsed) ? (parseFlowTimestamp(parsed.generatedAt)?.at ?? null) : null
  const horizonEnd = now + horizonMs
  const events = entries
    .map(flowEvent)
    .filter((event): event is CalendarEvent => event !== null)
    .filter((event) => (event.endsAt ?? event.startsAt) >= now && event.startsAt <= horizonEnd)
  const document: CalendarDocument = {
    events: sortAndCap(events, limit),
    generatedAt,
    sourceKind: 'flow',
  }
  if (isRecord(parsed) && absoluteFlowDate(parsed.generatedAt)) {
    explicitFlowGenerations.add(document)
  }
  return document
}

/** True when already-read text is a flow JSON document rather than iCalendar. */
const looksLikeFlow = (content: string): boolean =>
  content
    .replace(/^\uFEFF/, '')
    .trimStart()
    .startsWith('{')

/** The pure part: parse already-read text of either shape into a document. */
const parseCalendarDocumentText = (content: string, bounds: CalendarBounds): CalendarDocument =>
  looksLikeFlow(content) ? parseFlowDocument(content, bounds) : parseIcsDocument(content, bounds)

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

const readContent = async (path: string): Promise<string> => {
  let content = ''
  try {
    if ((await stat(path)).size > MAX_CALENDAR_FILE_BYTES) {
      throw new CalendarFileError('file_too_large', 'The calendar file is too large.')
    }
    content = await readFile(path, 'utf8')
  } catch (error) {
    calendarReadError(error)
  }
  return content
}

const readContentSync = (path: string): string => {
  let content = ''
  try {
    if (statSync(path).size > MAX_CALENDAR_FILE_BYTES) {
      throw new CalendarFileError('file_too_large', 'The calendar file is too large.')
    }
    content = readFileSync(path, 'utf8')
  } catch (error) {
    calendarReadError(error)
  }
  return content
}

interface CalendarReadOptions {
  readonly path: string
  readonly now: number
  readonly horizonMs?: number
  readonly limit?: number
}

const boundsOf = ({
  now,
  horizonMs = 7 * ONE_DAY_MS,
  limit = 50,
}: CalendarReadOptions): CalendarBounds => ({ now, horizonMs, limit })

/**
 * Read the chosen calendar file (either shape) off the main thread.
 *
 * `now` is injected so the window is deterministic. Events that have already
 * ended are dropped, and the window runs to `horizonMs` ahead. Results are
 * sorted by start time (ties by summary) and capped at `limit`.
 */
export const readCalendarDocument = async (
  options: CalendarReadOptions,
): Promise<CalendarDocument> =>
  parseCalendarDocumentText(await readContent(options.path), boundsOf(options))

/** The blocking document twin, for the ask path that reads synchronously. */
export const readCalendarDocumentSync = (options: CalendarReadOptions): CalendarDocument =>
  parseCalendarDocumentText(readContentSync(options.path), boundsOf(options))

/** Just the events of `readCalendarDocument`, for existing event-only readers. */
export const readCalendarEvents = async (options: CalendarReadOptions): Promise<CalendarEvent[]> =>
  (await readCalendarDocument(options)).events

/**
 * The blocking twin, for the ask path that already gathers its context
 * synchronously (it parses the workbook CSV on the same thread). New
 * main-process surfaces should use `readCalendarEvents`.
 */
export const readCalendarEventsSync = (options: CalendarReadOptions): CalendarEvent[] =>
  readCalendarDocumentSync(options).events

/** True when already-read flow JSON has at least one readable event. */
const flowHasReadableEvent = (content: string): boolean => {
  let parsed: unknown
  try {
    parsed = JSON.parse(content.replace(/^\uFEFF/, ''))
  } catch {
    return false
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.events)) return false
  return parsed.events.some((item) => flowEvent(item) !== null)
}

/**
 * Check that a chosen file is a calendar before anything is stored.
 *
 * Same size cap and typed errors as the reader. An iCalendar file needs a
 * VCALENDAR with a VEVENT; a flow file needs an events array with at least one
 * readable event. A calendar whose events are all in the past is legitimately
 * empty on screen, but a file with no readable event block at all is refused:
 * nothing is persisted for either refusal.
 */
/** True when iCalendar text carries both a VCALENDAR and at least one VEVENT block. */
const icsHasComponents = (content: string): boolean => {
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
  return hasComponent('VCALENDAR') && hasComponent('VEVENT')
}

export const validateCalendarFile = async (path: string): Promise<void> => {
  const content = await readContent(path)
  if (looksLikeFlow(content)) {
    if (!flowHasReadableEvent(content)) {
      throw new CalendarFileError('no_events', CALENDAR_FILE_INVALID_REASON)
    }
    return
  }
  if (!icsHasComponents(content)) {
    throw new CalendarFileError('no_events', CALENDAR_FILE_INVALID_REASON)
  }
}

/**
 * The validated document read the freshness watcher polls with. Classification
 * table, on real reader errors (the plain document reader above stays as is
 * for the calendar page):
 *
 * - `malformed` (structural): flow JSON that parsed but has the wrong shape
 *   (not an object, `events` not an array, or no readable event), and
 *   iCalendar text with no `BEGIN:VCALENDAR` or no `BEGIN:VEVENT` (which
 *   includes zero-byte and non-calendar text). A structurally sound calendar
 *   whose events are all outside the window is NOT malformed: it validates
 *   and reads as a legitimately empty document.
 * - `unreadable` (transient candidate): flow JSON that does not parse at all
 *   (a truncated mid-sync write is the expected cause) and other read
 *   failures the plain reader already classifies unreadable.
 * - `file_missing` / `file_too_large`: as the plain reader.
 */
export const readValidatedCalendarDocument = async (
  options: CalendarReadOptions,
): Promise<CalendarDocument> => {
  const content = await readContent(options.path)
  if (looksLikeFlow(content)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(content.replace(/^\uFEFF/, ''))
    } catch {
      throw new CalendarFileError(
        'unreadable',
        'The calendar file could not be read as a calendar flow file.',
      )
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.events)) {
      throw new CalendarFileError(
        'malformed',
        'The calendar file could not be read as a calendar flow file.',
      )
    }
    if (!flowHasReadableEvent(content)) {
      throw new CalendarFileError('malformed', CALENDAR_FILE_INVALID_REASON)
    }
  } else if (!icsHasComponents(content)) {
    throw new CalendarFileError('malformed', CALENDAR_FILE_INVALID_REASON)
  }
  return parseCalendarDocumentText(content, boundsOf(options))
}
