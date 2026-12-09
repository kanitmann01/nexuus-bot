// #41 review fixes: the proposal lives with the App-level conversation store, so
// its subscription stays alive while no view is mounted (tab switch); the Desk's
// opening brief refreshes when a committed inbox change is announced.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { AskView, createConversationStore } from './ask-view'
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
let askListeners = new Set<(event: unknown) => void>()
const onAskEvent = vi.fn((listener: (event: unknown) => void) => {
  askListeners.add(listener)
  return () => void askListeners.delete(listener)
})
const startAsk = vi.fn((_request: { requestId: string; question: string }) => new Promise(() => {}))
const approveAction = vi.fn()
const dismissAction = vi.fn()

beforeEach(() => {
  listeners = new Set()
  askListeners = new Set()
  getBrief.mockReset().mockResolvedValue(brief(0))
  onAskEvent.mockClear()
  startAsk.mockClear()
  approveAction.mockReset()
  dismissAction.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      getBrief,
      onActionProposed,
      onAskEvent,
      startAsk,
      approveAction,
      dismissAction,
    },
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

  it.each([
    ['executed', 'Marked as read'],
    ['dismissed', 'Dismissed; nothing changed'],
  ] as const)('shows the %s outcome after the view unmounts and remounts', async (status, copy) => {
    // pins: a consumed proposal never resurrects as an actionable card on return.
    const store = createConversationStore()
    if (status === 'executed')
      approveAction.mockResolvedValue({
        ok: true,
        data: { proposalId: proposal.proposalId, status },
      })
    else
      dismissAction.mockResolvedValue({
        ok: true,
        data: { proposalId: proposal.proposalId, status },
      })
    const view = render(<AskView store={store} />)
    const input = screen.getByRole('textbox', { name: /ask/i })
    fireEvent.change(input, { target: { value: 'q' } })
    await act(async () => void fireEvent.submit(input.closest('form') as HTMLFormElement))
    const requestId = startAsk.mock.calls[0]?.[0].requestId
    await act(async () => {
      for (const listener of [...askListeners])
        listener({ requestId, seq: 0, type: 'end', reason: 'complete', sources: [] })
    })
    await act(async () => {
      for (const listener of [...listeners]) listener({ ...proposal, requestId })
    })
    fireEvent.click(
      screen.getByRole('button', { name: status === 'executed' ? /approve/i : /dismiss/i }),
    )
    expect(await screen.findByText(copy)).toBeInTheDocument()

    view.unmount()
    render(<AskView store={store} />)
    expect(screen.getByText(copy)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /approve|dismiss/i })).not.toBeInTheDocument()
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
