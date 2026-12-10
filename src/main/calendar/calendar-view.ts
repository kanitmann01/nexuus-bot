import type { CalendarView } from '../../shared/calendar'
import { type CalendarEvent, readCalendarEvents } from './calendar-file'
import { type CalendarDatabase, getCalendarPath } from './calendar-store'

/** The event fields the renderer may see; nothing else crosses the bridge. */
const toView = (event: CalendarEvent): CalendarView['events'][number] => ({
  uid: event.uid,
  summary: event.summary,
  startsAt: event.startsAt,
  endsAt: event.endsAt,
  location: event.location,
  allDay: event.allDay,
})

/**
 * Reads the calendar place from the same store and reader the combined view
 * uses. No calendar file chosen is a successful, honest "not connected" state,
 * not an error; a chosen file that cannot be read throws CalendarFileError,
 * which the IPC handler turns into a typed envelope.
 */
export const composeCalendarView = async ({
  database,
  now,
}: {
  database: CalendarDatabase
  now: number
}): Promise<CalendarView> => {
  const path = getCalendarPath(database)
  if (path === null) return { connected: false, path: null, events: [] }
  const events = await readCalendarEvents({ path, now })
  return { connected: true, path, events: events.map(toView) }
}
