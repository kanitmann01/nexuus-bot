// #41 review fix: the card shows human copy and the inbox title, not raw ids.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AskApprovalCard } from './ask-approval-card'

const proposal = {
  proposalId: '00000000-0000-4000-8000-000000000002',
  requestId: '00000000-0000-4000-8000-000000000001',
  action: 'inbox.mark_read' as const,
  params: { itemId: 'welcome' },
  payloadHash: 'a'.repeat(64),
}

const approveAction = vi.fn()

beforeEach(() => {
  approveAction.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      listInbox: async () => ({
        ok: true,
        data: [
          {
            id: 'welcome',
            title: 'Welcome to Nexuus',
            body: 'body',
            source: 'Nexuus',
            receivedAt: 1,
            read: false,
          },
        ],
      }),
      approveAction,
      dismissAction: vi.fn(),
    },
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
