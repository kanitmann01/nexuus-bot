import { type JSX, useCallback } from 'react'
import type { CalendarEventView } from '../../shared/calendar'
import { PlacePlaceholder } from './place'
import { useIpcResult } from './use-ipc-result'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/** The file's own name; the full local path is not the owner's business here. */
const fileName = (path: string): string => path.split(/[\\/]/).pop() || path

const day = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(at)
const dayAndTime = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(at)

const when = (event: CalendarEventView): string =>
  event.allDay ? `All day · ${day(event.startsAt)}` : dayAndTime(event.startsAt)

/**
 * The Calendar place: the same store and reader the combined view uses,
 * through one typed IPC. No calendar connected is said plainly instead of
 * shown as an empty success; the events are what the one agent can actually
 * read, never a guess.
 */
export function CalendarView(): JSX.Element {
  const getCalendar = useCallback(() => window.desk.getCalendar(), [])
  const calendar = useIpcResult(getCalendar, { label: 'Reading the calendar' })

  if (calendar.status === 'loading') {
    return (
      <p role="status" className="m-0 text-sm text-[var(--muted)]">
        Reading the calendar…
      </p>
    )
  }

  if (calendar.status === 'error') {
    return (
      <p
        role="alert"
        data-error-code={calendar.error.code}
        className="m-0 text-sm text-[var(--bad)]"
      >
        {`I could not read the calendar. ${calendar.error.message}`}
      </p>
    )
  }

  if (!calendar.data.connected || calendar.data.path === null) {
    return (
      <PlacePlaceholder title="Calendar is not available yet">
        No calendar is connected. Once a calendar file is connected, the upcoming events I can read
        will show here.
      </PlacePlaceholder>
    )
  }

  const name = fileName(calendar.data.path)
  const events = calendar.data.events
  if (events.length === 0) {
    return (
      <PlacePlaceholder title={`Nothing on ${name} in the next 7 days`}>
        I read the calendar and found no upcoming events, so there is nothing to remind you of.
      </PlacePlaceholder>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 max-w-[620px] text-sm text-[var(--muted)]" data-agent-summary>
        I know about {plural(events.length, 'upcoming event')} from {name}.
      </p>
      <ul
        aria-label="Upcoming events"
        className="m-0 flex max-w-[620px] list-none flex-col gap-3 p-0"
      >
        {events.map((event) => (
          <li key={event.uid}>
            <article className={`${CARD} flex flex-col gap-1.5`}>
              <h2 className="m-0 text-base font-semibold">{event.summary}</h2>
              <p className="m-0 text-sm text-[var(--text-2)]">
                <time dateTime={new Date(event.startsAt).toISOString()}>{when(event)}</time>
                {event.location ? ` · ${event.location}` : ''}
              </p>
            </article>
          </li>
        ))}
      </ul>
    </div>
  )
}
