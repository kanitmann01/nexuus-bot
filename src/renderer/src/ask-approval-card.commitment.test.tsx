// #75: the approval card also carries commitment proposals, in human words.
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Commitment } from '../../shared/commitment'
import type { CommitmentListResult } from '../../shared/ipc-contract'
import { AskApprovalCard } from './ask-approval-card'

const commitment: Commitment = {
  id: '00000000-0000-4000-8000-000000000001',
  text: 'Send the invoice',
  status: 'active',
  createdAt: 1_772_611_200_000,
  updatedAt: 1_772_611_200_000,
}

const proposal = {
  proposalId: '00000000-0000-4000-8000-000000000002',
  requestId: '00000000-0000-4000-8000-000000000003',
  action: 'commitment.complete' as const,
  params: { commitmentId: commitment.id },
  payloadHash: 'a'.repeat(64),
}

const listCommitments = vi.fn<() => Promise<CommitmentListResult>>()
const approveAction = vi.fn()

beforeEach(() => {
  listCommitments.mockReset().mockResolvedValue({ ok: true, data: [commitment] })
  approveAction.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      listInbox: vi.fn(),
      listCommitments,
      approveAction,
      dismissAction: vi.fn(),
    },
  })
})

describe('AskApprovalCard with a commitment', () => {
  it('names the action in human words and shows the commitment text', async () => {
    render(<AskApprovalCard proposal={proposal} />)
    expect(screen.getByText('Finish a commitment')).toBeInTheDocument()
    expect(await screen.findByText('Send the invoice')).toBeInTheDocument()
    expect(listCommitments).toHaveBeenCalled()
  })

  it('says the commitment is gone rather than falling back to the raw id', async () => {
    listCommitments.mockResolvedValueOnce({ ok: true, data: [] })
    render(<AskApprovalCard proposal={proposal} />)
    expect(await screen.findByText('This commitment is no longer on your desk')).toBeInTheDocument()
    expect(screen.queryByText(/Commitment ID:/)).not.toBeInTheDocument()
  })

  it('says what the executed change did', async () => {
    approveAction.mockResolvedValue({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'executed' },
    })
    render(<AskApprovalCard proposal={proposal} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(await screen.findByText('Commitment finished')).toBeInTheDocument()
  })
})
