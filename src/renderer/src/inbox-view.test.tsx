import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItem, InboxListResult } from '../../shared/ipc-contract'
import { InboxView } from './inbox-view'

const items: InboxItem[] = [
  {
    id: 'welcome',
    title: 'Welcome to Nexuus',
    body: 'Your desk is local.',
    source: 'Nexuus',
    receivedAt: new Date('2026-02-03T04:05:06.000Z').getTime(),
    read: false,
  },
  {
    id: 'reply',
    title: 'A reply arrived',
    body: 'Here is what your agent found.',
    source: 'agent',
    receivedAt: new Date('2026-02-02T04:05:06.000Z').getTime(),
    read: true,
  },
]

const listInbox = vi.fn(async (): Promise<InboxListResult> => ({ ok: true, data: items }))

beforeEach(() => {
  listInbox.mockReset()
  listInbox.mockResolvedValue({ ok: true, data: items })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { listInbox },
  })
})

describe('InboxView', () => {
  it('renders the rows read from the store', async () => {
    render(<InboxView />)

    expect(await screen.findByRole('heading', { name: 'Welcome to Nexuus' })).toBeInTheDocument()
    expect(screen.getByText('Your desk is local.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'A reply arrived' })).toBeInTheDocument()
    expect(screen.getByText('Nexuus · unread')).toBeInTheDocument()
    expect(screen.getByText('agent')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(listInbox).toHaveBeenCalledTimes(1)
  })

  it('shows the empty state when the store has no rows', async () => {
    listInbox.mockResolvedValueOnce({ ok: true, data: [] })

    render(<InboxView />)

    expect(await screen.findByText(/The inbox is empty/)).toBeInTheDocument()
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
  })

  it('shows the typed envelope error instead of swallowing it', async () => {
    listInbox.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'UNTRUSTED_SENDER',
        message: 'The request did not come from the app renderer.',
      },
    })

    render(<InboxView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The request did not come from the app renderer.')
    expect(alert).toHaveAttribute('data-error-code', 'UNTRUSTED_SENDER')
  })

  it('shows a typed error when the bridge rejects', async () => {
    listInbox.mockRejectedValueOnce(new Error('ipc unavailable in this test'))

    render(<InboxView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The main process did not respond.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(alert).not.toHaveTextContent('ipc unavailable in this test')
  })
})
