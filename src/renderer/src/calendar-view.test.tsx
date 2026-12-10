import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarView as CalendarData } from '../../shared/calendar'
import type { CalendarViewResult } from '../../shared/ipc-contract'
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
const getCalendar = vi.fn(
  async (): Promise<CalendarViewResult> => ({
    ok: true,
    data: connected,
  }),
)

beforeEach(() => {
  getCalendar.mockReset()
  getCalendar.mockResolvedValue({ ok: true, data: connected })
  Object.defineProperty(window, 'desk', { configurable: true, value: { getCalendar } })
})

describe('CalendarView', () => {
  it('shows the upcoming events the one agent can read', async () => {
    render(<CalendarView />)

    expect(
      await screen.findByText('I know about 2 upcoming events from work.ics.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Standup' })).toBeInTheDocument()
    expect(screen.getByText(/Room 1/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Holiday' })).toBeInTheDocument()
    expect(screen.getByText(/All day/)).toBeInTheDocument()
    expect(document.querySelectorAll('time')).toHaveLength(2)
    expect(getCalendar).toHaveBeenCalledTimes(1)
  })

  it('says plainly that Calendar is not available yet when none is connected', async () => {
    getCalendar.mockResolvedValueOnce({
      ok: true,
      data: { connected: false, path: null, events: [] },
    })

    render(<CalendarView />)

    expect(await screen.findByText('Calendar is not available yet')).toBeInTheDocument()
  })

  it('is honest when the connected calendar has nothing ahead', async () => {
    getCalendar.mockResolvedValueOnce({
      ok: true,
      data: { connected: true, path: 'C:/calendar/work.ics', events: [] },
    })

    render(<CalendarView />)

    expect(await screen.findByText('Nothing on work.ics in the next 7 days')).toBeInTheDocument()
  })

  it('shows the typed envelope error instead of swallowing it', async () => {
    getCalendar.mockResolvedValueOnce({
      ok: false,
      error: { code: 'CALENDAR_UNAVAILABLE', message: 'The calendar file was not found.' },
    })

    render(<CalendarView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The calendar file was not found.')
    expect(alert).toHaveAttribute('data-error-code', 'CALENDAR_UNAVAILABLE')
  })

  it('shows a typed error when the bridge rejects', async () => {
    getCalendar.mockRejectedValueOnce(new Error('ipc unavailable in this test'))

    render(<CalendarView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The main process did not respond.')
  })
})
