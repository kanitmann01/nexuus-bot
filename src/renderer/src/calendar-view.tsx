import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
import type { CalendarEventView } from '../../shared/calendar'
import type { IpcError } from '../../shared/ipc-contract'
import { CalendarConnectControls, type CalendarConnectionState } from './calendar-connect'
import { BUTTON } from './control-styles'
import { PlacePlaceholder } from './place'
import { notifyReadinessChanged } from './readiness-refresh'
import { type MeetingTarget, meetingKeys } from './source-target'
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

/** Local calendar-day key (YYYY-MM-DD) for grouping by local date. */
const dayKey = (at: number): string => {
  const date = new Date(at)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const dateOfMonth = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${dateOfMonth}`
}

/** Today plus the next seven local days, the window the reader already uses. */
const WEEK_DAYS = 8

interface DaySection {
  readonly key: string
  readonly label: string
  readonly events: CalendarEventView[]
}

/**
 * Group events by the local date they start on: today first (including a
 * meeting still running from an earlier start), then each of the next seven
 * days. A day with no events still gets a plain section, and any later event
 * the reader returned keeps its own dated section instead of vanishing.
 */
const groupByDay = (events: readonly CalendarEventView[], now: Date): DaySection[] => {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const todayKey = dayKey(startOfToday.getTime())
  const sections: DaySection[] = []
  for (let offset = 0; offset < WEEK_DAYS; offset += 1) {
    const date = new Date(
      startOfToday.getFullYear(),
      startOfToday.getMonth(),
      startOfToday.getDate() + offset,
    )
    const key = dayKey(date.getTime())
    const label =
      offset === 0
        ? 'Today'
        : new Intl.DateTimeFormat(undefined, {
            weekday: 'long',
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          }).format(date)
    const dayEvents = events.filter((event) => {
      const eventKey = dayKey(event.startsAt)
      return offset === 0 ? eventKey <= todayKey : eventKey === key
    })
    sections.push({ key, label, events: dayEvents })
  }
  const lastKey = sections[sections.length - 1]?.key ?? todayKey
  const later = events
    .filter((event) => dayKey(event.startsAt) > lastKey)
    .sort((a, b) => a.startsAt - b.startsAt)
  for (const event of later) {
    const key = dayKey(event.startsAt)
    const existing = sections.find((section) => section.key === key)
    if (existing) {
      sections[sections.indexOf(existing)] = {
        ...existing,
        events: [...existing.events, event],
      }
    } else {
      sections.push({ key, label: day(event.startsAt), events: [event] })
    }
  }
  return sections
}

const attendeesText = (event: CalendarEventView): string => {
  const count = plural(event.attendees, 'attendee')
  if (event.attendeeNames.length === 0) return event.attendees > 0 ? count : ''
  const names = event.attendeeNames.join(', ')
  return event.attendees > 0 ? `${count}: ${names}` : names
}

// Focus scrolls the exact source into view for keyboard and pointer navigation
// alike. A stable ref does not steal focus back on later state updates.
const focusOnMount = (node: HTMLElement | null): void => node?.focus()

const EventCard = ({
  event,
  focused,
  fromSearch,
  focusRevision,
}: {
  event: CalendarEventView
  focused: boolean
  fromSearch: boolean
  focusRevision: number
}): JSX.Element => {
  const attendees = attendeesText(event)
  const focus = useCallback(
    (node: HTMLElement | null) => {
      void focusRevision
      focusOnMount(node)
    },
    [focusRevision],
  )
  return (
    <article
      className={`${CARD} flex flex-col gap-1.5 [overflow-wrap:anywhere]`}
      aria-label={event.summary}
      tabIndex={focused ? -1 : undefined}
      ref={focused ? focus : undefined}
    >
      {focused ? (
        <p className="m-0 text-sm text-[var(--text-2)]">
          {fromSearch ? 'From calendar search' : 'From Desk'}
        </p>
      ) : null}
      <h2 className="m-0 text-base font-semibold">{event.summary}</h2>
      <p className="m-0 text-sm text-[var(--text-2)]">
        <time dateTime={new Date(event.startsAt).toISOString()}>{when(event)}</time>
        {event.location ? ` · ${event.location}` : ''}
      </p>
      {attendees ? <p className="m-0 text-sm text-[var(--text-2)]">{attendees}</p> : null}
      {event.conflict ? (
        <p className="m-0 text-sm font-semibold text-[var(--bad)]">
          Conflicts with another meeting
        </p>
      ) : null}
      {event.prep.length > 0 ? (
        <div>
          <h3 className="mt-1 mb-1 text-sm font-semibold">Prep</h3>
          <ul className="m-0 list-disc pl-5 text-sm text-[var(--text-2)]">
            {event.prep.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  )
}

/**
 * The Calendar place: the same store and reader the combined view uses,
 * through one typed IPC. No calendar connected offers the file picker instead
 * of a passive placeholder; a failed read keeps the typed reason and offers the
 * picker as the way back. Connected events are grouped Today and over the next
 * seven days by local date. The events are what the one agent can actually
 * read, never a guess.
 */
export function CalendarView({
  focusMeeting,
}: {
  focusMeeting?: MeetingTarget | undefined
}): JSX.Element {
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<IpcError | null>(null)
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [applied, setApplied] = useState<string | null>(null)
  const [chosen, setChosen] = useState<MeetingTarget>()
  const [focusRevision, setFocusRevision] = useState(0)
  const [invalidated, setInvalidated] = useState(false)
  const searchWasOpen = useRef(false)
  const searchPanel = useRef<HTMLElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const restoreSearchFocus = useRef(false)

  const getCalendar = useCallback(() => {
    // `attempt` is read on purpose: a change must change the callback identity.
    void attempt
    return window.desk.getCalendar()
  }, [attempt])
  const calendar = useIpcResult(getCalendar, { label: 'Reading the calendar' })

  const invalidate = useCallback((): void => {
    if (searchPanel.current?.contains(document.activeElement)) restoreSearchFocus.current = true
    if (searchWasOpen.current) setInvalidated(true)
    searchWasOpen.current = false
    setApplied(null)
    setChosen(undefined)
    setAttempt((value) => value + 1)
  }, [])
  useEffect(() => window.desk.onSourcesChanged?.(invalidate), [invalidate])
  useEffect(() => {
    if (calendar.status === 'loading') return
    if (restoreSearchFocus.current && document.activeElement === document.body) {
      searchInput.current?.focus()
    }
    restoreSearchFocus.current = false
  }, [calendar])

  const changed = (): void => {
    // Both the place and the header pill re-read from the new connection.
    invalidate()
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
          Choose an iCalendar (.ics) file or a calendar flow (.json) file and the upcoming events I
          can read will show here.
        </PlacePlaceholder>
        {controls('disconnected')}
        {actionAlert}
        {actionNotice}
      </div>
    )
  }

  const name = calendarFileName(calendar.data.path)
  const events = calendar.data.events
  // UIDs may repeat across occurrences. Only the original opening request
  // targets a meeting: never carry its identity over to a replacement file.
  const target = chosen ?? (attempt === 0 ? focusMeeting : undefined)
  const matches = target
    ? events.filter((event) => event.uid === target.uid && event.startsAt === target.startsAt)
    : []
  const linked = matches.length === 1 ? matches[0] : undefined
  const missing =
    target && !linked ? (
      <p
        tabIndex={-1}
        ref={focusOnMount}
        role="status"
        className="m-0 text-sm text-[var(--text-2)]"
      >
        {matches.length > 1
          ? 'More than one calendar entry matches this meeting. Check the entries below.'
          : 'This meeting is no longer in the upcoming calendar. It may have ended, moved or been removed.'}
      </p>
    ) : null
  // Connected and empty is a successful read with nothing ahead, never the
  // unreadable error above: the file was read and simply has nothing soon.
  if (events.length === 0) {
    return (
      <div className="flex max-w-[620px] flex-col items-start gap-3">
        {missing}
        <PlacePlaceholder title={`Nothing on ${name} in the next 7 days`}>
          I read the calendar and found no upcoming events, so there is nothing to remind you of.
        </PlacePlaceholder>
        {controls('connected')}
        {actionAlert}
        {actionNotice}
      </div>
    )
  }

  const sections = groupByDay(events, new Date())
  const rowKey = meetingKeys()
  const hits =
    applied === null
      ? []
      : events.filter((event) => event.summary.toLowerCase().includes(applied.toLowerCase()))
  const hitKey = meetingKeys()

  return (
    <div className="flex flex-col gap-3">
      {missing}
      {controls('connected')}
      {actionAlert}
      {actionNotice}
      <p className="m-0 max-w-[620px] text-sm text-[var(--muted)]" data-agent-summary>
        Showing {plural(events.length, 'upcoming event')} from {name}.
      </p>
      {calendar.data.generatedAt !== null ? (
        <p className="m-0 max-w-[620px] text-sm text-[var(--muted)]">
          Calendar file updated {dayAndTime(calendar.data.generatedAt)}.
        </p>
      ) : null}
      <section
        ref={searchPanel}
        aria-label="Find in local calendar"
        className="flex max-w-[620px] flex-col gap-2"
      >
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!query.trim() || busy) return
            searchWasOpen.current = true
            setInvalidated(false)
            setApplied(query.trim())
            setChosen(undefined)
          }}
        >
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            Find in local calendar
            <input
              type="search"
              ref={searchInput}
              maxLength={160}
              value={query}
              className="min-w-0 rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2"
              onChange={(event) => {
                setQuery(event.target.value)
                setApplied(null)
              }}
            />
          </label>
          <button type="submit" className={BUTTON} disabled={!query.trim() || busy}>
            {invalidated ? 'Find again' : 'Find'}
          </button>
        </form>
        <p className="m-0 text-xs text-[var(--text-2)]">
          Titles only, from the upcoming calendar shown here. No AI or other sources.
        </p>
        {invalidated ? (
          <p role="status" className="m-0 text-sm">
            Sources refreshed. Find again to check the latest calendar view.
          </p>
        ) : null}
        {applied !== null ? (
          <>
            <p role="status" className="m-0 text-sm">
              {hits.length === 0
                ? 'No calendar titles matched.'
                : `${plural(hits.length, 'matching title')} in ${name}.`}
            </p>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {hits.map((event) => {
                const exact = events.filter(
                  (candidate) =>
                    candidate.uid === event.uid && candidate.startsAt === event.startsAt,
                )
                return (
                  <li key={hitKey(event.uid, event.startsAt)} className="[overflow-wrap:anywhere]">
                    {exact.length === 1 ? (
                      <button
                        type="button"
                        className={BUTTON}
                        disabled={busy}
                        onClick={() => {
                          setChosen({ uid: event.uid, startsAt: event.startsAt })
                          setFocusRevision((value) => value + 1)
                        }}
                      >
                        Open {event.summary} · {when(event)}
                      </button>
                    ) : (
                      <p className="m-0 text-sm">
                        {event.summary} · {when(event)} · Duplicate occurrence; cannot open an exact
                        match.
                      </p>
                    )}
                  </li>
                )
              })}
            </ul>
          </>
        ) : null}
      </section>
      {sections.map((section) => (
        <section key={section.key} aria-label={section.label} className="flex flex-col gap-3">
          <h2 className="m-0 max-w-[620px] text-base font-semibold">{section.label}</h2>
          {section.events.length === 0 ? (
            <p className="m-0 max-w-[620px] text-sm text-[var(--muted)]">No events.</p>
          ) : (
            <ul
              aria-label={`Events for ${section.label}`}
              className="m-0 flex max-w-[620px] list-none flex-col gap-3 p-0"
            >
              {section.events.map((event) => (
                <li key={rowKey(event.uid, event.startsAt)}>
                  <EventCard
                    event={event}
                    focused={event === linked}
                    fromSearch={chosen !== undefined}
                    focusRevision={event === linked ? focusRevision : 0}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  )
}
