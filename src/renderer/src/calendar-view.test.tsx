import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarView as CalendarData } from '../../shared/calendar'
import type {
  CalendarDisconnectResult,
  CalendarPickFileResult,
  CalendarViewResult,
} from '../../shared/ipc-contract'
import { CalendarView } from './calendar-view'

const START = Date.UTC(2026, 3, 1, 9, 15)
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
    },
    {
      uid: 'holiday',
      summary: 'Holiday',
      startsAt: Date.UTC(2026, 3, 2),
      endsAt: null,
      location: null,
      allDay: true,
    },
  ],
}
const notConnected: CalendarData = { connected: false, path: null, events: [] }

const getCalendar = vi.fn<() => Promise<CalendarViewResult>>()
const pickCalendarFile = vi.fn<() => Promise<CalendarPickFileResult>>()
const disconnectCalendar = vi.fn<() => Promise<CalendarDisconnectResult>>()

beforeEach(() => {
  getCalendar.mockReset()
  getCalendar.mockResolvedValue({ ok: true, data: connected })
  pickCalendarFile.mockReset()
  disconnectCalendar.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getCalendar, pickCalendarFile, disconnectCalendar },
  })
})

describe('CalendarView', () => {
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

  // Pins the refetch: the place re-reads after a pick instead of trusting its old copy.
  it('re-reads after a successful pick and shows the new events', async () => {
    getCalendar
      .mockResolvedValueOnce({ ok: true, data: notConnected })
      .mockResolvedValue({ ok: true, data: connected })
    pickCalendarFile.mockResolvedValue({ ok: true, data: connected })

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
      data: { connected: true, path: 'C:/calendar/work.ics', events: [] },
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
})
