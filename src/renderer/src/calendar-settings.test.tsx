import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarView } from '../../shared/calendar'
import type {
  CalendarDisconnectResult,
  CalendarPickFileResult,
  CalendarViewResult,
} from '../../shared/ipc-contract'
import { CalendarSettings } from './calendar-settings'
import { subscribeReadinessChanged } from './readiness-refresh'

const connected: CalendarView = {
  connected: true,
  path: 'C:/Users/owner/calendar/work.ics',
  events: [],
}
const notConnected: CalendarView = { connected: false, path: null, events: [] }

const getCalendar = vi.fn<() => Promise<CalendarViewResult>>()
const pickCalendarFile = vi.fn<() => Promise<CalendarPickFileResult>>()
const disconnectCalendar = vi.fn<() => Promise<CalendarDisconnectResult>>()

beforeEach(() => {
  getCalendar.mockReset()
  getCalendar.mockResolvedValue({ ok: true, data: notConnected })
  pickCalendarFile.mockReset()
  disconnectCalendar.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getCalendar, pickCalendarFile, disconnectCalendar },
  })
})

describe('CalendarSettings', () => {
  it('says no file is connected and offers the picker', async () => {
    render(<CalendarSettings />)

    expect(await screen.findByText('No calendar file is connected.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose calendar file' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument()
  })

  it('shows the connected file name with replace and disconnect', async () => {
    getCalendar.mockResolvedValue({ ok: true, data: connected })

    render(<CalendarSettings />)

    expect(await screen.findByText('Connected to work.ics.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Replace file' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
  })

  // Pins that the card surfaces the typed refusal instead of a silent no-op.
  it('shows a refused pick with its typed code', async () => {
    pickCalendarFile.mockResolvedValue({
      ok: false,
      error: {
        code: 'CALENDAR_FILE_INVALID',
        message: 'This file is not an iCalendar file with any events.',
      },
    })

    render(<CalendarSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose calendar file' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'CALENDAR_FILE_INVALID')
    expect(alert).toHaveTextContent('This file is not an iCalendar file with any events.')
  })

  // Pins the live header pill: a connect or disconnect in Settings must signal a re-read.
  it('signals a readiness re-read on connect and on disconnect', async () => {
    const seen = vi.fn()
    const unsubscribe = subscribeReadinessChanged(seen)
    try {
      getCalendar
        .mockResolvedValueOnce({ ok: true, data: notConnected })
        .mockResolvedValueOnce({ ok: true, data: connected })
        .mockResolvedValue({ ok: true, data: notConnected })
      pickCalendarFile.mockResolvedValue({ ok: true, data: connected })
      disconnectCalendar.mockResolvedValue({ ok: true, data: notConnected })

      render(<CalendarSettings />)
      fireEvent.click(await screen.findByRole('button', { name: 'Choose calendar file' }))
      await waitFor(() => expect(seen).toHaveBeenCalledTimes(1))

      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
      await waitFor(() => expect(seen).toHaveBeenCalledTimes(2))
    } finally {
      unsubscribe()
    }
  })
})
