import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  it('keeps the arrival target during a superseded list read and never steals focus back', async () => {
    let refresh = (): void => {}
    Object.assign(window.desk, {
      onMailChanged: (listener: () => void) => {
        refresh = listener
        return () => {}
      },
    })
    let resolveFirst: ((result: InboxListResult) => void) | undefined
    const first = new Promise<InboxListResult>((resolve) => {
      resolveFirst = resolve
    })
    listInbox.mockReturnValueOnce(first)
    render(
      <>
        <button type="button">Keep focus here</button>
        <InboxView focusTarget={{ kind: 'item', id: 'reply' }} />
      </>,
    )
    expect(listInbox).toHaveBeenCalledOnce()
    act(() => refresh())
    const row = await screen.findByRole('article', { name: 'A reply arrived' })
    expect(row).toHaveFocus()
    await act(async () => {
      resolveFirst?.({ ok: true, data: [] })
      await first
    })
    expect(row).toHaveFocus()
    const button = screen.getByRole('button', { name: 'Keep focus here' })
    button.focus()
    act(() => refresh())
    expect(await screen.findByText('Here is what your agent found.')).toBeVisible()
    expect(screen.queryByText('From Desk')).not.toBeInTheDocument()
    expect(button).toHaveFocus()
  })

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

  it('offers Mark handled on a mail line and refreshes after it succeeds', async () => {
    const mailItem: InboxItem = {
      id: 'mail-thread:North contract',
      title: 'North contract',
      body: 'Priya · 1 message',
      source: 'North contract',
      receivedAt: Date.parse('2026-11-11T12:00:00Z'),
      read: false,
    }
    listInbox.mockResolvedValue({ ok: true, data: [mailItem] })
    const markMailHandled = vi.fn(async () => ({ ok: true as const, data: { handled: true } }))
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: { listInbox, markMailHandled, onMailChanged: () => () => {} },
    })

    render(<InboxView />)
    // The subject is the heading once; the source line must not repeat it.
    expect(await screen.findByRole('heading', { name: 'North contract' })).toBeInTheDocument()
    expect(screen.getAllByText('North contract')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Mark handled' }))

    await waitFor(() => expect(markMailHandled).toHaveBeenCalledWith({ itemId: mailItem.id }))
    await waitFor(() => expect(listInbox).toHaveBeenCalledTimes(2))
  })

  it('says undated instead of rendering the epoch', async () => {
    listInbox.mockResolvedValue({
      ok: true,
      data: [
        {
          id: 'mail-thread:Undated',
          title: 'Undated',
          body: 'An unknown sender · 1 message · undated',
          source: 'Undated',
          receivedAt: 0,
          read: false,
        },
      ],
    })
    render(<InboxView />)
    expect(await screen.findByText('undated')).toBeInTheDocument()
    expect(screen.queryByText(/1969|1970/)).not.toBeInTheDocument()
    expect(screen.queryByRole('time')).not.toBeInTheDocument()
  })

  it('speaks one agent summary of unread and handled activity', async () => {
    render(<InboxView />)

    expect(
      await screen.findByText('I see 2 messages in your inbox: 1 unread and 1 handled.'),
    ).toBeInTheDocument()
  })
})

describe('InboxView sample labelling', () => {
  it('shows one banner and a per-row chip for sample mail', async () => {
    const firstItem = items[0]
    if (!firstItem) throw new Error('expected at least one inbox item')
    listInbox.mockResolvedValueOnce({
      ok: true,
      data: [
        {
          ...firstItem,
          id: 'sample-inbox-renewal',
          title: 'Sample renewal',
          source: 'Sample',
        },
      ],
    })
    render(<InboxView />)

    expect(await screen.findByText('You are looking at sample data.')).toBeInTheDocument()
    expect(screen.getByText('Sample')).toBeInTheDocument()
  })
})
