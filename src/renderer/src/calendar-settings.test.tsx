import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  generatedAt: null,
  sourceKind: 'ics',
}
const notConnected: CalendarView = {
  connected: false,
  path: null,
  events: [],
  generatedAt: null,
  sourceKind: null,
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
  getCalendar.mockResolvedValue({ ok: true, data: notConnected })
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

  // Pins P1: a cancelled dialog changes nothing, in the card or in the header pill.
  it('says nothing changed on a cancelled pick and does not signal readiness', async () => {
    pickCalendarFile.mockResolvedValue({ ok: true, data: { changed: false } })

    render(<CalendarSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose calendar file' }))

    expect(await screen.findByText('Nothing changed.')).toBeInTheDocument()
    expect(screen.queryByText('Calendar file connected.')).not.toBeInTheDocument()
    expect(getCalendar).toHaveBeenCalledTimes(1)
    expect(readiness).not.toHaveBeenCalled()
  })

  // Pins the connected cancel case: the card keeps its file and does not re-read.
  it('keeps the connected calendar on a cancelled replacement pick', async () => {
    getCalendar.mockResolvedValue({ ok: true, data: connected })
    pickCalendarFile.mockResolvedValue({ ok: true, data: { changed: false } })

    render(<CalendarSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Replace file' }))

    expect(await screen.findByText('Nothing changed.')).toBeInTheDocument()
    expect(screen.getByText('Connected to work.ics.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Replace file' })).toBeInTheDocument()
    expect(getCalendar).toHaveBeenCalledTimes(1)
    expect(readiness).not.toHaveBeenCalled()
  })

  // Pins P2: a failed load keeps its reason and typed code, not just a generic line.
  it('shows a failed load with its code and reason', async () => {
    getCalendar.mockResolvedValue({
      ok: false,
      error: { code: 'CALENDAR_UNAVAILABLE', message: 'The calendar file was not found.' },
    })

    render(<CalendarSettings />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'CALENDAR_UNAVAILABLE')
    expect(alert).toHaveTextContent('The calendar file was not found.')
  })

  // Pins P2: a refused replacement keeps the connected calendar readable and replaceable.
  it('keeps the connected state when a replacement is refused', async () => {
    getCalendar.mockResolvedValue({ ok: true, data: connected })
    pickCalendarFile.mockResolvedValue({
      ok: false,
      error: {
        code: 'CALENDAR_FILE_INVALID',
        message: 'This file is not an iCalendar file with any events.',
      },
    })

    render(<CalendarSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Replace file' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'CALENDAR_FILE_INVALID')
    expect(screen.getByText('Connected to work.ics.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Replace file' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Choose calendar file' })).not.toBeInTheDocument()
    expect(readiness).not.toHaveBeenCalled()
  })

  // Pins that the card never claims a connection state before the first read resolves.
  it('shows no connection claim while the first read is pending', async () => {
    let answer: (value: CalendarViewResult) => void = () => {}
    getCalendar.mockReturnValue(
      new Promise<CalendarViewResult>((resolve) => {
        answer = resolve
      }),
    )

    render(<CalendarSettings />)

    expect(screen.getByText('Reading the calendar…')).toBeInTheDocument()
    expect(screen.queryByText('No calendar file is connected.')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Choose calendar file' })).not.toBeInTheDocument()

    answer({ ok: true, data: notConnected })
    expect(await screen.findByText('No calendar file is connected.')).toBeInTheDocument()
  })

  // Pins the live header pill: a connect or disconnect in Settings must signal a re-read.
  it('signals a readiness re-read on connect and on disconnect', async () => {
    getCalendar
      .mockResolvedValueOnce({ ok: true, data: notConnected })
      .mockResolvedValueOnce({ ok: true, data: connected })
      .mockResolvedValue({ ok: true, data: notConnected })
    pickCalendarFile.mockResolvedValue({ ok: true, data: { changed: true, view: connected } })
    disconnectCalendar.mockResolvedValue({ ok: true, data: notConnected })

    render(<CalendarSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Choose calendar file' }))
    await waitFor(() => expect(readiness).toHaveBeenCalledTimes(1))

    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(readiness).toHaveBeenCalledTimes(2))
  })
})
