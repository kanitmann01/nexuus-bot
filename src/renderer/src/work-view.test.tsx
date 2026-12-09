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
