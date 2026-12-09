import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkViewIpcResult } from '../../shared/ipc-contract'
import type { WorkView as WorkViewData } from '../../shared/work-view'
import { WorkView } from './work-view'

const view: WorkViewData = {
  generatedAt: 1_772_611_200_000,
  note: '1 unread message. No calendar is connected.',
  sources: [
    { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.' },
    { id: 'calendar', status: 'unavailable', count: 0, note: 'No calendar is connected.' },
    { id: 'mail', status: 'ready', count: 1, note: '1 unread message.' },
  ],
  items: [
    {
      key: 'mail:m1',
      source: 'mail',
      title: 'Renewal · 日本語',
      detail: 'body of the message 👍',
      at: 1_772_611_000_000,
      endsAt: null,
      allDay: false,
    },
  ],
}

const getWorkView = vi.fn<() => Promise<WorkViewIpcResult>>()

beforeEach(() => {
  getWorkView.mockReset()
  Object.defineProperty(window, 'desk', { configurable: true, value: { getWorkView } })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WorkView', () => {
  it('shows a status while the combined view loads', () => {
    getWorkView.mockReturnValue(new Promise(() => {}))
    render(<WorkView />)
    expect(screen.getByRole('status')).toHaveTextContent('Gathering your work…')
  })

  it('renders the pooled items, every source state and unicode unchanged', async () => {
    getWorkView.mockResolvedValue({ ok: true, data: view })
    render(<WorkView />)

    expect(await screen.findByText('In one view')).toBeInTheDocument()
    expect(screen.getByText(view.note)).toBeInTheDocument()
    expect(screen.getByText('Renewal · 日本語')).toBeInTheDocument()
    expect(screen.getByText('body of the message 👍')).toBeInTheDocument()
    const calendar = screen.getByText('Calendar').closest('li')
    expect(calendar).toHaveAttribute('data-source-status', 'unavailable')
    expect(screen.getByText('No calendar is connected.')).toBeInTheDocument()
    // Degradation is announced, not carried by colour alone.
    expect(screen.getByText('Unavailable:')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Sources' })).toHaveAttribute('aria-live', 'polite')
  })

  it('offers a retry while a source is unavailable, and announces the refetched summary', async () => {
    getWorkView.mockResolvedValueOnce({ ok: true, data: view }).mockResolvedValueOnce({
      ok: true,
      data: {
        ...view,
        note: 'Nothing is waiting.',
        sources: view.sources.map((source) => ({
          ...source,
          status: 'quiet' as const,
          note:
            source.id === 'calendar' ? 'Nothing on calendar.ics in the next 7 days.' : source.note,
        })),
      },
    })
    render(<WorkView />)

    await screen.findByText('In one view')
    fireEvent.click(screen.getByRole('button', { name: 'Retry sources' }))
    const summary = screen.getByRole('list', { name: 'Sources' })
    await waitFor(() => expect(summary).toHaveTextContent('Nothing on calendar.ics'))
    expect(screen.queryByRole('button', { name: 'Retry sources' })).not.toBeInTheDocument()
  })

  it('shows an all-day entry as All day, without repeating a midnight timestamp', async () => {
    const midnight = new Date(2026, 11, 9).getTime()
    getWorkView.mockResolvedValue({
      ok: true,
      data: {
        ...view,
        items: [
          {
            key: 'calendar:evt',
            source: 'calendar',
            title: 'Holiday',
            detail: 'Salle 2',
            at: midnight,
            endsAt: midnight + 86_400_000,
            allDay: true,
          },
        ],
      },
    })
    render(<WorkView />)
    expect(await screen.findByText('Holiday')).toBeInTheDocument()
    expect(screen.getByText('All day')).toBeInTheDocument()
    expect(screen.queryByText(/12:00 AM/)).not.toBeInTheDocument()
  })

  it('lets the Desk omit a source the opening brief already lists, keeping its state', async () => {
    getWorkView.mockResolvedValue({
      ok: true,
      data: {
        ...view,
        items: [
          ...view.items,
          {
            key: 'workbook:changed:r1',
            source: 'workbook',
            title: 'Only in the brief',
            detail: 'Changed · $1.00 → $2.00',
            at: 1_772_611_100_000,
            endsAt: null,
            allDay: false,
          },
        ],
      },
    })
    render(<WorkView omitSources={['workbook']} />)
    expect(await screen.findByText('Renewal · 日本語')).toBeInTheDocument()
    expect(screen.queryByText('Only in the brief')).not.toBeInTheDocument()
    expect(screen.getByText('No workbook changes.')).toBeInTheDocument()
  })

  it('says plainly when there is nothing waiting', async () => {
    getWorkView.mockResolvedValue({
      ok: true,
      data: {
        ...view,
        items: [],
        note: 'Nothing is asking for you right now.',
        sources: view.sources.map((source) => ({ ...source, status: 'quiet' as const, count: 0 })),
      },
    })
    render(<WorkView />)
    expect(await screen.findByText(/Nothing is waiting/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry sources' })).not.toBeInTheDocument()
  })

  it('surfaces a typed IPC error and retries on request', async () => {
    getWorkView
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
      })
      .mockResolvedValueOnce({ ok: true, data: view })
    render(<WorkView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'INVALID_PAYLOAD')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(getWorkView).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('In one view')).toBeInTheDocument()
  })

  it('turns a bridge rejection into an INTERNAL error, not a crash', async () => {
    getWorkView.mockRejectedValue(new Error('ipc unavailable'))
    render(<WorkView />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(alert).not.toHaveTextContent('ipc unavailable')
  })
})
