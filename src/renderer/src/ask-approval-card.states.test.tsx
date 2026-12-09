import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AskApprovalCard } from './ask-approval-card'

const proposal = {
  proposalId: '00000000-0000-4000-8000-000000000001',
  requestId: '00000000-0000-4000-8000-000000000002',
  action: 'inbox.mark_read' as const,
  params: { itemId: 'welcome' },
  payloadHash: 'a'.repeat(64),
}
const approveAction = vi.fn()
const dismissAction = vi.fn()

beforeEach(() => {
  approveAction.mockReset()
  dismissAction.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { approveAction, dismissAction },
  })
})

const approve = (): void => {
  render(<AskApprovalCard proposal={proposal} />)
  fireEvent.click(screen.getByRole('button', { name: /approve/i }))
}

describe('AskApprovalCard terminal states', () => {
  it('shows the fixed failure copy for an unexpected error and drops the controls', async () => {
    // pins: a non-unavailable failure is never presented as success or retried silently
    approveAction.mockResolvedValue({ ok: false, error: { code: 'INTERNAL', message: 'boom' } })
    approve()
    expect(await screen.findByText('The action could not be completed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /approve|dismiss/i })).not.toBeInTheDocument()
  })

  it('shows the unknown-outcome guidance when the bridge rejects', async () => {
    // pins: a lost response is not success and offers no retry-approve button
    approveAction.mockRejectedValue(new Error('bridge lost'))
    approve()
    expect(await screen.findByText('Outcome unknown; check the inbox')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /approve|dismiss/i })).not.toBeInTheDocument()
  })
})
