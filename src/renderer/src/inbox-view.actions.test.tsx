import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItem, InboxListResult, MailMarkHandledResult } from '../../shared/ipc-contract'
import { InboxView } from './inbox-view'

const mailItem = (read: boolean): InboxItem => ({
  id: 'mail-thread:North contract',
  title: 'North contract',
  body: 'Priya Sharma <priya@example.com> · 1 message',
  source: 'North contract',
  receivedAt: new Date('2026-02-03T04:05:06.000Z').getTime(),
  read,
})

const listInbox = vi.fn(async (): Promise<InboxListResult> => ({ ok: true, data: [] }))
const markMailHandled = vi.fn(
  async (): Promise<MailMarkHandledResult> => ({
    ok: true,
    data: { handled: true },
  }),
)

beforeEach(() => {
  listInbox.mockReset()
  markMailHandled.mockReset()
  markMailHandled.mockResolvedValue({ ok: true, data: { handled: true } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { listInbox, markMailHandled },
  })
})

describe('InboxView mail rows', () => {
  it('keeps the typed code when marking a mail item handled is refused', async () => {
    listInbox.mockResolvedValue({ ok: true, data: [mailItem(false)] })
    markMailHandled.mockResolvedValueOnce({
      ok: false,
      error: { code: 'MAIL_ITEM_NOT_FOUND', message: 'That inbox item is no longer waiting.' },
    })
    render(<InboxView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Mark handled' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('That inbox item is no longer waiting.')
    expect(alert).toHaveAttribute('data-error-code', 'MAIL_ITEM_NOT_FOUND')
  })

  it('still names the source on a mail row that was already read', async () => {
    listInbox.mockResolvedValue({ ok: true, data: [mailItem(true)] })
    render(<InboxView />)

    expect(await screen.findByText('mail')).toBeInTheDocument()
  })

  it('shows the source and the unread mark together on an unread mail row', async () => {
    listInbox.mockResolvedValue({ ok: true, data: [mailItem(false)] })
    render(<InboxView />)

    expect(await screen.findByText('mail · unread')).toBeInTheDocument()
  })
})
