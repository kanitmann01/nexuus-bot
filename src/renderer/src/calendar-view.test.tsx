import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarView as CalendarData } from '../../shared/calendar'
import type {
  CalendarDisconnectResult,
  CalendarPickFileResult,
  CalendarViewResult,
} from '../../shared/ipc-contract'
import { CalendarView } from './calendar-view'
import { subscribeReadinessChanged } from './readiness-refresh'

const START = Date.UTC(2026, 3, 1, 9, 15)
const noAttendees = { attendees: 0, attendeeNames: [], conflict: false, prep: [] }
const connected: CalendarData = {
  connected: true,
  path: 'C:/Users/owner/calendar/work.ics',
  events: [
    {
      uid: 'standup',
      summary: 'Standup',
      startsAt: START,
      endsAt: START + 1_800_000,
      location: 'Room 1',
      allDay: false,
      ...noAttendees,
    },
    {
      uid: 'holiday',
      summary: 'Holiday',
      startsAt: Date.UTC(2026, 3, 2),
      endsAt: null,
      location: null,
      allDay: true,
      ...noAttendees,
    },
  ],
  generatedAt: null,
  sourceKind: 'ics',
}
const notConnected: CalendarData = {
  connected: false,
  path: null,
  events: [],
  generatedAt: null,
  sourceKind: null,
}
const replaced: CalendarData = {
  connected: true,
  path: 'C:/Users/owner/calendar/team.ics',
  events: [
    {
      uid: 'review',
      summary: 'Design review',
      startsAt: START,
      endsAt: null,
      location: null,
      allDay: false,
      ...noAttendees,
    },
  ],
  generatedAt: null,
  sourceKind: 'ics',
}

const getCalendar = vi.fn<() => Promise<CalendarViewResult>>()
const pickCalendarFile = vi.fn<() => Promise<CalendarPickFileResult>>()
const disconnectCalendar = vi.fn<() => Promise<CalendarDisconnectResult>>()
const readiness = vi.fn()
let unsubscribeReadiness = (): void => {}

beforeEach(() => {
  readiness.mockClear()
  unsubscribeReadiness = subscribeReadinessChanged(readiness)
  getCalendar.mockReset()
  getCalendar.mockResolvedValue({ ok: true, data: connected })
  pickCalendarFile.mockReset()
  disconnectCalendar.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getCalendar, pickCalendarFile, disconnectCalendar },
  })
})

afterEach(() => {
  unsubscribeReadiness()
})

describe('CalendarView', () => {
  it('invalidates before first Find and discards superseded results even if the latest refresh fails', async () => {
    let notify = (): void => {}
    Object.assign(window.desk, {
      onSourcesChanged: (listener: () => void) => {
        notify = listener
        return () => {}
      },
    })
    render(<CalendarView />)
    const input = await screen.findByRole('searchbox', { name: 'Find in local calendar' })
    fireEvent.change(input, { target: { value: 'Standup' } })
    input.focus()
    let finish: (value: CalendarViewResult) => void = () => {}
    getCalendar.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    await act(async () => notify())
    expect(screen.queryByRole('button', { name: 'Find' })).toBeNull()
    getCalendar.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INTERNAL', message: 'Fixture refresh refused.' },
    })
    await act(async () => notify())
    expect(await screen.findByRole('alert')).toHaveTextContent('Fixture refresh refused.')
    await act(async () => finish({ ok: true, data: connected }))
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('article', { name: 'Standup' })).toBeNull()
    getCalendar.mockResolvedValueOnce({ ok: true, data: { ...replaced, path: connected.path } })
    await act(async () => notify())
    expect(await screen.findByRole('searchbox')).toHaveValue('Standup')
    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    expect(screen.getByText('No calendar titles matched.')).toBeVisible()
  })

  it('restores search input focus after a successful observed refresh', async () => {
    let notify = (): void => {}
    Object.assign(window.desk, {
      onSourcesChanged: (listener: () => void) => {
        notify = listener
        return () => {}
      },
    })
    render(<CalendarView />)
    const input = await screen.findByRole('searchbox')
    input.focus()
    await act(async () => notify())
    expect(await screen.findByRole('searchbox')).toHaveFocus()
  })

  it('finds literal titles, focuses an exact occurrence, and drops results on a source change', async () => {
    const first = connected.events[0]
    if (!first) throw new Error('Missing test meeting')
    const next = { ...first, startsAt: START + 3_600_000, summary: 'Second standup' }
    getCalendar.mockResolvedValueOnce({ ok: true, data: { ...connected, events: [first, next] } })
    let notify = (): void => {}
    Object.assign(window.desk, {
      onSourcesChanged: (listener: () => void) => {
        notify = listener
        return () => {}
      },
    })
    render(<CalendarView />)
    const search = await screen.findByRole('region', { name: 'Find in local calendar' })
    const field = within(search).getByRole('searchbox')
    expect(within(search).getByRole('button', { name: 'Find' })).toBeDisabled()
    fireEvent.change(field, { target: { value: 'Room 1' } })
    fireEvent.click(within(search).getByRole('button', { name: 'Find' }))
    expect(within(search).getByText('No calendar titles matched.')).toBeVisible()
    fireEvent.change(field, { target: { value: ' STANDUP ' } })
    fireEvent.click(within(search).getByRole('button', { name: 'Find' }))
    fireEvent.click(within(search).getByRole('button', { name: /Open Second standup/ }))
    const found = screen.getByRole('article', { name: 'Second standup' })
    expect(found).toHaveFocus()
    expect(found).toHaveTextContent('From calendar search')
    expect(getCalendar).toHaveBeenCalledTimes(1)
    getCalendar.mockResolvedValueOnce({ ok: true, data: { ...replaced, path: connected.path } })
    await act(async () => notify())
    expect(screen.queryByRole('button', { name: /Open Second standup/ })).toBeNull()
    expect(await screen.findByRole('button', { name: 'Find again' })).toBeVisible()
    expect(pickCalendarFile).not.toHaveBeenCalled()
  })

  it('does not offer exact links for duplicate occurrence keys', async () => {
    const first = connected.events[0]
    if (!first) throw new Error('Missing test meeting')
    getCalendar.mockResolvedValueOnce({
      ok: true,
      data: { ...connected, events: [first, { ...first, summary: 'Other standup' }] },
    })
    render(<CalendarView />)
    const search = await screen.findByRole('region', { name: 'Find in local calendar' })
    fireEvent.change(within(search).getByRole('searchbox'), { target: { value: 'standup' } })
    fireEvent.click(within(search).getByRole('button', { name: 'Find' }))
    expect(within(search).getAllByText(/duplicate occurrence/i)).toHaveLength(2)
    expect(within(search).queryByRole('button', { name: /^Open / })).toBeNull()
  })
  it('focuses the exact occurrence linked from Desk even when an earlier meeting shares its uid', async () => {
    const first = connected.events[0]
    if (!first) throw new Error('Missing test meeting')
    const next = { ...first, startsAt: START + 3_600_000, endsAt: null, summary: 'Second standup' }
    getCalendar.mockResolvedValueOnce({
      ok: true,
      data: { ...connected, events: [...connected.events, next] },
    })
    render(<CalendarView focusMeeting={{ uid: 'standup', startsAt: next.startsAt }} />)

    const match = await screen.findByRole('article', { name: 'Second standup' })
    expect(match).toHaveFocus()
    expect(match).toHaveTextContent('From Desk')
    expect(screen.getByRole('article', { name: 'Standup' })).not.toHaveFocus()
  })

  it('keeps both entries and explains an ambiguous Desk link instead of picking the first', async () => {
    const first = connected.events[0]
    if (!first) throw new Error('Missing test meeting')
    getCalendar.mockResolvedValueOnce({
      ok: true,
      data: { ...connected, events: [first, { ...first, summary: 'Conflicting export' }] },
    })
    render(<CalendarView focusMeeting={{ uid: 'standup', startsAt: START }} />)

    await screen.findByRole('article', { name: 'Conflicting export' })
    expect(screen.getByRole('article', { name: 'Standup' })).toBeVisible()
    expect(screen.queryByText('From Desk')).not.toBeInTheDocument()
    expect(screen.getByText(/more than one calendar entry matches/i)).toHaveFocus()
  })

  it('explains a moved or ended Desk meeting without focusing a different occurrence', async () => {
    render(<CalendarView focusMeeting={{ uid: 'standup', startsAt: START + 1 }} />)

    const missing = await screen.findByText(/no longer in the upcoming calendar/i)
    expect(missing).toHaveFocus()
    expect(screen.queryByText('From Desk')).not.toBeInTheDocument()
    getCalendar.mockResolvedValue({ ok: true, data: replaced })
    pickCalendarFile.mockResolvedValue({ ok: true, data: { changed: true, view: replaced } })
    fireEvent.click(screen.getByRole('button', { name: 'Replace file' }))
    await screen.findByText('Design review')
    expect(screen.queryByText(/no longer in the upcoming calendar/i)).not.toBeInTheDocument()
  })

  it('keeps a source-link miss explicit even when the upcoming list is empty', async () => {
    getCalendar.mockResolvedValueOnce({ ok: true, data: { ...connected, events: [] } })
    render(<CalendarView focusMeeting={{ uid: 'standup', startsAt: START }} />)
    expect(await screen.findByText(/no longer in the upcoming calendar/i)).toHaveFocus()
    expect(screen.getByText('Nothing on work.ics in the next 7 days')).toBeInTheDocument()
  })

  it('shows the upcoming events the one agent can read', async () => {
    render(<CalendarView />)

    expect(await screen.findByText('Showing 2 upcoming events from work.ics.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Standup' })).toBeInTheDocument()
    expect(screen.getByText(/Room 1/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Holiday' })).toBeInTheDocument()
    expect(screen.getByText(/All day/)).toBeInTheDocument()
    expect(document.querySelectorAll('time')).toHaveLength(2)
    expect(getCalendar).toHaveBeenCalledTimes(1)
  })

  // Pins the action instead of the old passive placeholder: a bare profile can connect.
  it('offers the file picker when no calendar is connected', async () => {
    getCalendar.mockResolvedValueOnce({ ok: true, data: notConnected })

    render(<CalendarView />)

    expect(await screen.findByText('No calendar connected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose calendar file' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Replace file' })).not.toBeInTheDocument()
  })

  // Pins that a refused file surfaces the typed code and never looks connected.
  it('shows a refused pick as CALENDAR_FILE_INVALID and stays unconnected', async () => {
    getCalendar.mockResolvedValue({ ok: true, data: notConnected })
    pickCalendarFile.mockResolvedValue({
      ok: false,
      error: {
        code: 'CALENDAR_FILE_INVALID',
        message: 'This file is not an iCalendar file with any events.',
      },
    })

    render(<CalendarView />)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose calendar file' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'CALENDAR_FILE_INVALID')
    expect(alert).toHaveTextContent('This file is not an iCalendar file with any events.')
    expect(screen.getByText('No calendar connected')).toBeInTheDocument()
    expect(screen.queryByText(/Showing .* upcoming event/)).not.toBeInTheDocument()
  })

  // Pins P1: a cancelled dialog is never presented as a connection.
  it('says nothing changed on a cancelled pick while disconnected', async () => {
    getCalendar.mockResolvedValue({ ok: true, data: notConnected })
    pickCalendarFile.mockResolvedValue({ ok: true, data: { changed: false } })

    render(<CalendarView />)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose calendar file' }))

    expect(await screen.findByText('Nothing changed.')).toBeInTheDocument()
    expect(screen.getByText('No calendar connected')).toBeInTheDocument()
    expect(getCalendar).toHaveBeenCalledTimes(1)
    expect(readiness).not.toHaveBeenCalled()
  })

  it('keeps the connected calendar and says nothing changed on a cancelled pick', async () => {
    getCalendar.mockResolvedValue({ ok: true, data: connected })
    pickCalendarFile.mockResolvedValue({ ok: true, data: { changed: false } })

    render(<CalendarView />)
    fireEvent.click(await screen.findByRole('button', { name: 'Replace file' }))

    expect(await screen.findByText('Nothing changed.')).toBeInTheDocument()
    expect(screen.getByText('Showing 2 upcoming events from work.ics.')).toBeInTheDocument()
    expect(getCalendar).toHaveBeenCalledTimes(1)
    expect(readiness).not.toHaveBeenCalled()
  })

  // Pins the Replace flow end to end, including the re-read and the readiness signal.
  it('replaces the connected file and shows the new events', async () => {
    getCalendar
      .mockResolvedValueOnce({ ok: true, data: connected })
      .mockResolvedValue({ ok: true, data: replaced })
    pickCalendarFile.mockResolvedValue({ ok: true, data: { changed: true, view: replaced } })

    render(<CalendarView />)
    fireEvent.click(await screen.findByRole('button', { name: 'Replace file' }))

    expect(await screen.findByText('Showing 1 upcoming event from team.ics.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Design review' })).toBeInTheDocument()
    await waitFor(() => expect(getCalendar).toHaveBeenCalledTimes(2))
    expect(readiness).toHaveBeenCalledTimes(1)
  })

  // Pins the refetch: the place re-reads after a pick instead of trusting its old copy.
  it('re-reads after a successful pick and shows the new events', async () => {
    getCalendar
      .mockResolvedValueOnce({ ok: true, data: notConnected })
      .mockResolvedValue({ ok: true, data: connected })
    pickCalendarFile.mockResolvedValue({ ok: true, data: { changed: true, view: connected } })

    render(<CalendarView />)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose calendar file' }))

    expect(await screen.findByText('Showing 2 upcoming events from work.ics.')).toBeInTheDocument()
    await waitFor(() => expect(getCalendar).toHaveBeenCalledTimes(2))
  })

  // Pins the return path: Disconnect puts the place back in its not-connected state.
  it('returns to the not-connected state after Disconnect', async () => {
    getCalendar
      .mockResolvedValueOnce({ ok: true, data: connected })
      .mockResolvedValue({ ok: true, data: notConnected })
    disconnectCalendar.mockResolvedValue({ ok: true, data: notConnected })

    render(<CalendarView />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))

    expect(await screen.findByText('No calendar connected')).toBeInTheDocument()
    expect(disconnectCalendar).toHaveBeenCalledTimes(1)
  })

  it('is honest when the connected calendar has nothing ahead', async () => {
    getCalendar.mockResolvedValueOnce({
      ok: true,
      data: {
        connected: true,
        path: 'C:/calendar/work.ics',
        events: [],
        generatedAt: null,
        sourceKind: 'flow',
      },
    })

    render(<CalendarView />)

    expect(await screen.findByText('Nothing on work.ics in the next 7 days')).toBeInTheDocument()
  })

  // Pins visible degradation plus recovery: the read error keeps its code and still
  // offers the picker, so a deleted file is not a dead end.
  it('shows the typed read error and offers the picker as recovery', async () => {
    getCalendar.mockResolvedValueOnce({
      ok: false,
      error: { code: 'CALENDAR_UNAVAILABLE', message: 'The calendar file was not found.' },
    })

    render(<CalendarView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The calendar file was not found.')
    expect(alert).toHaveAttribute('data-error-code', 'CALENDAR_UNAVAILABLE')
    expect(screen.getByRole('button', { name: 'Choose calendar file' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
  })

  it('shows a typed error when the bridge rejects', async () => {
    getCalendar.mockRejectedValueOnce(new Error('ipc unavailable in this test'))

    render(<CalendarView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The main process did not respond.')
  })

  // Pins the Today/week grouping by local date, the text (not colour alone)
  // conflict marking, attendee count and names, and the Prep list.
  it('groups by local day with conflict text, attendees and prep', async () => {
    const now = new Date()
    const at = (offset: number, hour: number, minute = 0): number =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, minute).getTime()
    const tomorrowLabel = new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(at(1, 0))
    const flow: CalendarData = {
      connected: true,
      path: 'C:/Users/owner/calendar/calendar_sync.json',
      generatedAt: at(0, 8),
      sourceKind: 'flow',
      events: [
        {
          uid: 'alpha',
          summary: 'Alpha meeting',
          startsAt: at(0, 10),
          endsAt: at(0, 11),
          location: 'Room 1',
          allDay: false,
          attendees: 2,
          attendeeNames: ['Ada Lovelace', 'Alan Turing'],
          conflict: true,
          prep: [
            'Confirm with Ada Lovelace',
            'Confirm with Alan Turing',
            'Review the agenda so you walk in knowing the point',
          ],
        },
        {
          uid: 'beta',
          summary: 'Beta meeting',
          startsAt: at(0, 10, 30),
          endsAt: at(0, 11, 30),
          location: null,
          allDay: false,
          attendees: 6,
          attendeeNames: [],
          conflict: true,
          prep: [],
        },
        {
          uid: 'gamma',
          summary: 'Gamma meeting',
          startsAt: at(1, 9),
          endsAt: at(1, 10),
          location: null,
          allDay: false,
          attendees: 0,
          attendeeNames: [],
          conflict: false,
          prep: [],
        },
      ],
    }
    getCalendar.mockResolvedValueOnce({ ok: true, data: flow })

    render(<CalendarView />)

    expect(
      await screen.findByText('Showing 3 upcoming events from calendar_sync.json.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: tomorrowLabel })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Alpha meeting' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Gamma meeting' })).toBeInTheDocument()
    // Attendees: names form shows count and names, number form shows the count.
    expect(screen.getByText(/2 attendees: Ada Lovelace, Alan Turing/)).toBeInTheDocument()
    expect(screen.getByText('6 attendees')).toBeInTheDocument()
    // Conflict is visible text on both overlapping meetings.
    expect(screen.getAllByText('Conflicts with another meeting')).toHaveLength(2)
    // Prep lists confirm-with steps for the named attendees.
    expect(screen.getByText('Prep')).toBeInTheDocument()
    expect(screen.getByText('Confirm with Ada Lovelace')).toBeInTheDocument()
    expect(screen.getByText('Confirm with Alan Turing')).toBeInTheDocument()
    // Days with nothing ahead still get their plain empty section.
    expect(screen.getAllByText('No events.').length).toBeGreaterThan(0)
  })
})
