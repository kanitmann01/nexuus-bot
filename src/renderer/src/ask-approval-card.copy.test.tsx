// #41 review fix: the card shows human copy and the inbox title, not raw ids.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItem, InboxListResult } from '../../shared/ipc-contract'
import { AskApprovalCard } from './ask-approval-card'

const proposal = {
  proposalId: '00000000-0000-4000-8000-000000000002',
  requestId: '00000000-0000-4000-8000-000000000001',
  action: 'inbox.mark_read' as const,
  params: { itemId: 'welcome' },
  payloadHash: 'a'.repeat(64),
}

const welcome: InboxItem = {
  id: 'welcome',
  title: 'Welcome to Nexuus',
  body: 'body',
  source: 'Nexuus',
  receivedAt: 1,
  read: false,
}

const listInbox = vi.fn<() => Promise<InboxListResult>>()
const approveAction = vi.fn()

const defer = <T,>(): { promise: Promise<T>; resolve(value: T): void } => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(() => {
  listInbox.mockReset().mockResolvedValue({ ok: true, data: [welcome] })
  approveAction.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { listInbox, approveAction, dismissAction: vi.fn() },
  })
})

describe('AskApprovalCard copy', () => {
  it('names the action in human words and identifies the item by title, not raw ids', async () => {
    // pins: the protocol id and opaque target id never reach the user when a title exists
    render(<AskApprovalCard proposal={proposal} />)
    expect(screen.getByText('Mark inbox item as read')).toBeInTheDocument()
    expect(await screen.findByText('Welcome to Nexuus')).toBeInTheDocument()
    expect(screen.queryByText('inbox.mark_read')).not.toBeInTheDocument()
    expect(screen.queryByText(/Item ID:/)).not.toBeInTheDocument()
  })

  it('shows no protocol identifier while the inbox title lookup is in flight', async () => {
    // pins: a slow lookup cannot flash the raw fallback before the title arrives
    const pending = defer<InboxListResult>()
    listInbox.mockReturnValueOnce(pending.promise)
    render(<AskApprovalCard proposal={proposal} />)
    expect(screen.queryByText('inbox.mark_read')).not.toBeInTheDocument()
    expect(screen.queryByText(/Item ID:/)).not.toBeInTheDocument()
    await act(async () => pending.resolve({ ok: true, data: [welcome] }))
    expect(await screen.findByText('Welcome to Nexuus')).toBeInTheDocument()
    expect(screen.queryByText('inbox.mark_read')).not.toBeInTheDocument()
  })

  it('says the item is gone instead of falling back to raw ids when the lookup misses', async () => {
    // pins: a resolved miss is not the no-inbox fallback
    listInbox.mockResolvedValueOnce({ ok: true, data: [] })
    render(<AskApprovalCard proposal={proposal} />)
    expect(await screen.findByText('This item is no longer in your inbox')).toBeInTheDocument()
    expect(screen.queryByText('inbox.mark_read')).not.toBeInTheDocument()
    expect(screen.queryByText(/Item ID:/)).not.toBeInTheDocument()
  })

  it('announces that it is waiting for confirmation while the approve is in flight', async () => {
    // pins: a pending native confirmation is visible and the card is marked busy
    approveAction.mockReturnValueOnce(new Promise(() => {}))
    render(<AskApprovalCard proposal={proposal} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(await screen.findByText('Waiting for confirmation…')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Proposed action' })).toHaveAttribute(
      'aria-busy',
      'true',
    )
    await act(async () => {})
  })
})
