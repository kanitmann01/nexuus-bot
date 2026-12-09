// #41 review fixes: the proposal lives with the App-level conversation store, so
// its subscription stays alive while no view is mounted (tab switch); the Desk's
// opening brief refreshes when a committed inbox change is announced.
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { createConversationStore } from './ask-view'
import { DeskView } from './desk-view'
import { notifyInboxChanged } from './inbox-refresh'

const brief = (unreadCount: number): BriefIpcResult => ({
  ok: true,
  data: {
    generatedAt: 1_772_611_200_000,
    workbook: { status: 'no-baseline' },
    inbox: { unreadCount, items: [] },
  },
})
const proposal = {
  proposalId: '00000000-0000-4000-8000-000000000002',
  requestId: '00000000-0000-4000-8000-000000000001',
  action: 'inbox.mark_read',
  params: { itemId: 'welcome' },
  payloadHash: 'a'.repeat(64),
}
const getBrief = vi.fn(async (): Promise<BriefIpcResult> => brief(0))
let listeners = new Set<(event: unknown) => void>()
const onActionProposed = vi.fn((listener: (event: unknown) => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
})

beforeEach(() => {
  listeners = new Set()
  getBrief.mockReset().mockResolvedValue(brief(0))
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getBrief, onActionProposed },
  })
})

describe('proposal lifetime follows the conversation store, not the tab', () => {
  it('keeps one subscription and the proposal while no view is mounted', () => {
    const store = createConversationStore()
    store.start()
    store.start()
    expect(onActionProposed).toHaveBeenCalledTimes(1)

    // AskView is unmounted on another tab: the App-owned store is still listening.
    for (const listener of [...listeners]) listener(proposal)
    expect(store.proposal()).toEqual(proposal)

    store.stop()
    expect(listeners.size).toBe(0)
  })
})

describe('Desk inbox freshness', () => {
  it('refetches the opening brief when the inbox changes', async () => {
    getBrief.mockResolvedValueOnce(brief(1)).mockResolvedValue(brief(0))
    render(<DeskView />)
    expect(await screen.findByText('1 unread')).toBeInTheDocument()
    notifyInboxChanged()
    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('0 unread')).toBeInTheDocument()
  })
})
