import { win32 } from 'node:path'
import { type CalendarView, MAX_ATTENDEE_NAMES, MAX_PREP_ITEMS } from '../../shared/calendar'
import { type CalendarEvent, readCalendarDocument } from './calendar-file'
import { type CalendarDatabase, getCalendarPath } from './calendar-store'

/**
 * The three generic preparation steps every meeting gets. Deterministic copy
 * computed in main, with no model call; the model breakdown is a later item.
 */
export const GENERIC_PREP_STEPS: readonly string[] = [
  'Review the agenda so you walk in knowing the point',
  'Note the one decision you need from this meeting',
  'Decide what you will offer to own afterwards',
]

/**
 * Prep for one event: confirm with each named attendee (exact duplicates
 * dropped, order kept), then generic steps, capped.
 */
export const prepForEvent = (event: CalendarEvent): string[] => {
  const seen = new Set<string>()
  const names = event.attendeeNames.slice(0, MAX_ATTENDEE_NAMES).filter((name) => {
    if (name.trim().length === 0 || seen.has(name)) return false
    seen.add(name)
    return true
  })
  return [...names.map((name) => `Confirm with ${name}`), ...GENERIC_PREP_STEPS].slice(
    0,
    MAX_PREP_ITEMS,
  )
}

/**
 * Keep the actual overlapping occurrences: distinct events in the same
 * series can share a UID. All-day events never conflict, and an event with
 * no end lasts only at its start instant here.
 */
const conflictsFor = (events: readonly CalendarEvent[]): ReadonlySet<CalendarEvent> => {
  const flagged = new Set<CalendarEvent>()
  const timed = events.filter((event) => !event.allDay)
  for (let index = 0; index < timed.length; index += 1) {
    const first = timed[index]
    if (!first) continue
    const firstEnd = first.endsAt ?? first.startsAt
    for (let other = index + 1; other < timed.length; other += 1) {
      const second = timed[other]
      if (!second) continue
      const secondEnd = second.endsAt ?? second.startsAt
      if (first.startsAt < secondEnd && second.startsAt < firstEnd) {
        flagged.add(first)
        flagged.add(second)
      }
    }
  }
  return flagged
}

/** The event fields the renderer may see; nothing else crosses the bridge. */
const toView = (
  event: CalendarEvent,
  conflicts: ReadonlySet<CalendarEvent>,
): CalendarView['events'][number] => ({
  uid: event.uid,
  summary: event.summary,
  startsAt: event.startsAt,
  endsAt: event.endsAt,
  location: event.location,
  allDay: event.allDay,
  attendees: event.attendees,
  attendeeNames: [...event.attendeeNames].slice(0, MAX_ATTENDEE_NAMES),
  conflict: conflicts.has(event),
  prep: prepForEvent(event),
})

/**
 * Reads the calendar place from the same store and reader the combined view
 * uses. No calendar file chosen is a successful, honest "not connected" state,
 * not an error; a chosen file that cannot be read throws CalendarFileError,
 * which the IPC handler turns into a typed envelope. A connected file with
 * nothing ahead is a successful empty list, never that error.
 */
export const composeCalendarView = async ({
  database,
  now,
}: {
  database: CalendarDatabase
  now: number
}): Promise<CalendarView> => {
  const path = getCalendarPath(database)
  if (path === null) {
    return { connected: false, path: null, events: [], generatedAt: null, sourceKind: null }
  }
  const document = await readCalendarDocument({ path, now })
  const conflicts = conflictsFor(document.events)
  return {
    connected: true,
    // The persisted path belongs to main. win32 accepts both separators.
    path: win32.basename(path),
    events: document.events.map((event) => toView(event, conflicts)),
    generatedAt: document.generatedAt,
    sourceKind: document.sourceKind,
  }
}
