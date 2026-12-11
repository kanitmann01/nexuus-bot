import { type JSX, useCallback, useState } from 'react'
import type { CalendarEventView } from '../../shared/calendar'
import type { IpcError } from '../../shared/ipc-contract'
import { CalendarConnectControls, type CalendarConnectionState } from './calendar-connect'
import { PlacePlaceholder } from './place'
import { notifyReadinessChanged } from './readiness-refresh'
import { useIpcResult } from './use-ipc-result'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'

const bridgeError: IpcError = { code: 'INTERNAL', message: 'The main process did not respond.' }

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/** The file's own name; the full local path is not the owner's business here. */
export const calendarFileName = (path: string): string => path.split(/[\\/]/).pop() || path

const day = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(at)
const dayAndTime = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(at)

const when = (event: CalendarEventView): string =>
  event.allDay ? `All day · ${day(event.startsAt)}` : dayAndTime(event.startsAt)

/**
 * The Calendar place: the same store and reader the combined view uses,
 * through one typed IPC. No calendar connected offers the file picker instead
 * of a passive placeholder; a failed read keeps the typed reason and offers the
 * picker as the way back. The events are what the one agent can actually read,
 * never a guess.
 */
export function CalendarView(): JSX.Element {
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<IpcError | null>(null)
  const [notice, setNotice] = useState('')

  const getCalendar = useCallback(() => {
    // `attempt` is read on purpose: a change must change the callback identity.
    void attempt
    return window.desk.getCalendar()
  }, [attempt])
  const calendar = useIpcResult(getCalendar, { label: 'Reading the calendar' })

  const changed = (): void => {
    // Both the place and the header pill re-read from the new connection.
    setAttempt((value) => value + 1)
    notifyReadinessChanged()
  }

  const runPick = async (): Promise<void> => {
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      const result = await window.desk.pickCalendarFile()
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      // A cancelled dialog is not a connection: nothing re-reads and nothing says so.
      if (!result.data.changed) {
        setNotice('Nothing changed.')
        return
      }
      changed()
    } catch {
      setActionError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const runDisconnect = async (): Promise<void> => {
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      const result = await window.desk.disconnectCalendar()
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      changed()
    } catch {
      setActionError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const controls = (state: CalendarConnectionState): JSX.Element => (
    <CalendarConnectControls
      state={state}
      busy={busy}
      onPick={() => {
        void runPick()
      }}
      onDisconnect={() => {
        void runDisconnect()
      }}
    />
  )

  const actionAlert = actionError ? (
    <p role="alert" data-error-code={actionError.code} className="m-0 text-sm text-[var(--bad)]">
      {actionError.message}
    </p>
  ) : null

  const actionNotice = notice ? (
    <p role="status" className="m-0 text-sm text-[var(--text-2)]">
      {notice}
    </p>
  ) : null

  if (calendar.status === 'loading') {
    return (
      <p role="status" className="m-0 text-sm text-[var(--muted)]">
        Reading the calendar…
      </p>
    )
  }

  if (calendar.status === 'error') {
    return (
      <div className="flex max-w-[620px] flex-col items-start gap-3">
        <p
          role="alert"
          data-error-code={calendar.error.code}
          className="m-0 text-sm text-[var(--bad)]"
        >
          {`I could not read the calendar. ${calendar.error.message}`}
        </p>
        {controls('unreadable')}
        {actionAlert}
        {actionNotice}
      </div>
    )
  }

  if (!calendar.data.connected || calendar.data.path === null) {
    return (
      <div className="flex max-w-[620px] flex-col items-start gap-3">
        <PlacePlaceholder title="No calendar connected">
          Choose an iCalendar (.ics) file and the upcoming events I can read will show here.
        </PlacePlaceholder>
        {controls('disconnected')}
        {actionAlert}
        {actionNotice}
      </div>
    )
  }

  const name = calendarFileName(calendar.data.path)
  const events = calendar.data.events
  if (events.length === 0) {
    return (
      <div className="flex max-w-[620px] flex-col items-start gap-3">
        <PlacePlaceholder title={`Nothing on ${name} in the next 7 days`}>
          I read the calendar and found no upcoming events, so there is nothing to remind you of.
        </PlacePlaceholder>
        {controls('connected')}
        {actionAlert}
        {actionNotice}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {controls('connected')}
      {actionAlert}
      {actionNotice}
      <p className="m-0 max-w-[620px] text-sm text-[var(--muted)]" data-agent-summary>
        Showing {plural(events.length, 'upcoming event')} from {name}.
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
