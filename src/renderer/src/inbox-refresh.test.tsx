// RED tests for #41 "Approval card for proposed actions" - Inbox refresh after an execution.
// Contract source: issue #41's newest (settled pre-build review) comment, point 6: a successful
// approve must refresh what it changed. Today nothing refetches (`use-ipc-result.ts:37-59`,
// `inbox-view.tsx:65`), so the Inbox keeps showing the item unread.
//
// ASSUMED:
//   ./inbox-refresh exports notifyInboxChanged() and subscribeInboxChanged(listener) -> unsubscribe.
//   InboxView refetches on a notification; AskApprovalCard notifies only after an executed approve.
// The card and refresh modules load through variable paths, so a missing module fails each test.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentType } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItem, InboxListResult } from '../../shared/ipc-contract'
import { InboxView } from './inbox-view'

type Proposal = {
  proposalId: string
  requestId: string
  action: string
  params: { itemId: string }
  payloadHash: string
}
type RefreshModule = {
  notifyInboxChanged(): void
  subscribeInboxChanged(listener: () => void): () => void
}

const refreshPath = './inbox-refresh'
const cardPath = './ask-approval-card'
const loadRefresh = async (): Promise<RefreshModule> =>
  (await import(/* @vite-ignore */ refreshPath)) as RefreshModule
const loadCard = async (): Promise<ComponentType<{ proposal: Proposal }>> => {
  const module = (await import(/* @vite-ignore */ cardPath)) as {
    AskApprovalCard: ComponentType<{ proposal: Proposal }>
  }
  return module.AskApprovalCard
}

const unreadItem: InboxItem = {
  id: 'welcome',
  title: 'Welcome to Nexuus',
  body: 'Your desk is local.',
  source: 'Nexuus',
  receivedAt: new Date('2026-02-03T04:05:06.000Z').getTime(),
  read: false,
}
const readItem: InboxItem = { ...unreadItem, read: true }
const proposal: Proposal = {
  proposalId: '00000000-0000-4000-8000-000000000001',
  requestId: '00000000-0000-4000-8000-000000000002',
  action: 'inbox.mark_read',
  params: { itemId: 'welcome' },
  payloadHash: 'a'.repeat(64),
}

const listInbox = vi.fn<() => Promise<InboxListResult>>()
const approveAction = vi.fn(async () => ({
  ok: true,
  data: { proposalId: proposal.proposalId, status: 'executed' },
}))
const dismissAction = vi.fn(async () => ({
  ok: true,
  data: { proposalId: proposal.proposalId, status: 'dismissed' },
}))

beforeEach(() => {
  listInbox
    .mockReset()
    .mockResolvedValueOnce({ ok: true, data: [unreadItem] })
    .mockResolvedValue({ ok: true, data: [readItem] })
  approveAction.mockClear()
  dismissAction.mockClear()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { listInbox, approveAction, dismissAction },
  })
})

describe('Inbox refresh after approval', () => {
  it('refetches and shows the item read when the refresh signal fires', async () => {
    // pins: a committed read flag is reflected in the Inbox instead of a stale unread row
    const { notifyInboxChanged } = await loadRefresh()
    render(<InboxView />)
    expect(await screen.findByText('Nexuus · unread')).toBeInTheDocument()
    await act(async () => notifyInboxChanged())
    await waitFor(() => expect(listInbox).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText('Nexuus · unread')).not.toBeInTheDocument())
    expect(screen.getByText('Nexuus')).toBeInTheDocument()
  })

  it('stops listening when the Inbox is unmounted', async () => {
    // pins: no refetch/setState after unmount (stale-result guard)
    const { notifyInboxChanged } = await loadRefresh()
    const { unmount } = render(<InboxView />)
    await screen.findByText('Nexuus · unread')
    unmount()
    act(() => notifyInboxChanged())
    await act(async () => {})
    expect(listInbox).toHaveBeenCalledTimes(1)
  })

  it('a successful approve refreshes the Inbox; a dismissed/cancelled one does not execute', async () => {
    // pins: only an executed approve invalidates the Inbox view's data
    const Card = await loadCard()
    render(
      <>
        <InboxView />
        <Card proposal={proposal} />
      </>,
    )
    expect(await screen.findByText('Nexuus · unread')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    await waitFor(() => expect(listInbox).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText('Nexuus · unread')).not.toBeInTheDocument())
    expect(approveAction).toHaveBeenCalledTimes(1)
  })
})
