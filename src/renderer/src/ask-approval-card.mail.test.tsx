// #260: the approval card carries mail proposals in human words, and a draft
// saved without opening the mail app is shown honestly with a way to the file.
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAIL_PREVIEW_MAX } from '../../shared/action'
import type { InboxListResult } from '../../shared/ipc-contract'
import { AskApprovalCard } from './ask-approval-card'

const item = {
  id: 'mail-thread:North contract',
  title: 'North contract',
  body: 'Priya Sharma · 1 message',
  source: 'North contract',
  receivedAt: 1_800_000_000_000,
  read: false,
}

const proposal = {
  proposalId: '00000000-0000-4000-8000-000000000002',
  requestId: '00000000-0000-4000-8000-000000000003',
  payloadHash: 'a'.repeat(64),
}

const sendProposal = (body: string) => ({
  ...proposal,
  action: 'mail.send' as const,
  params: { to: 'Priya <priya@example.com>', subject: 'Plan for Tuesday', body },
})
const replyProposal = (body: string) => ({
  ...proposal,
  action: 'mail.reply' as const,
  params: { itemId: item.id, body },
  reply: {
    to: 'Priya Sharma <priya@example.com>',
    subject: 'Re: North contract',
    inReplyTo: '<packaged-1@example.com>',
  },
})
const fileProposal = () => ({
  ...proposal,
  action: 'mail.file' as const,
  params: { itemId: item.id },
})

const approveAction = vi.fn()
const listInbox = vi.fn<() => Promise<InboxListResult>>()
const showDraft = vi.fn(async () => ({ ok: true as const, data: { shown: true } }))

beforeEach(() => {
  approveAction.mockReset()
  listInbox.mockReset().mockResolvedValue({ ok: true, data: [item] })
  showDraft.mockClear()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      listInbox,
      listCommitments: vi.fn(),
      approveAction,
      dismissAction: vi.fn(),
      showDraft,
    },
  })
})

describe('AskApprovalCard with a mail proposal', () => {
  it('names send, reply and file in human words and shows recipient, subject and a bounded body preview, never raw JSON', async () => {
    // pins: informed consent without raw action JSON, and the preview stays bounded
    const long = 'x'.repeat(MAIL_PREVIEW_MAX + 100)
    const first = render(<AskApprovalCard proposal={sendProposal(long)} />)
    // Draft language only: this app never sends.
    expect(screen.getByText('Draft an email')).toBeInTheDocument()
    expect(screen.queryByText(/^Send/)).not.toBeInTheDocument()
    expect(screen.getByText(/To: priya@example\.com/)).toBeInTheDocument()
    expect(screen.getByText(/Subject: Plan for Tuesday/)).toBeInTheDocument()
    expect(screen.getByText(`${'x'.repeat(MAIL_PREVIEW_MAX)}…`)).toBeInTheDocument()
    expect(screen.queryByText(long)).not.toBeInTheDocument()
    expect(first.container.textContent).not.toContain('mail.send')
    expect(first.container.textContent).not.toContain('{')
    first.unmount()

    const second = render(<AskApprovalCard proposal={replyProposal('Thanks for the update.')} />)
    expect(screen.getByText('Prepare a reply')).toBeInTheDocument()
    expect(await screen.findByText('North contract')).toBeInTheDocument()
    // The real recipient and subject main resolved, not just the thread id.
    expect(screen.getByText(/To: Priya Sharma <priya@example\.com>/)).toBeInTheDocument()
    expect(screen.getByText(/Subject: Re: North contract/)).toBeInTheDocument()
    expect(screen.getByText('Thanks for the update.')).toBeInTheDocument()
    expect(second.container.textContent).not.toContain('mail.reply')
    second.unmount()

    const third = render(<AskApprovalCard proposal={fileProposal()} />)
    expect(screen.getByText('File a thread as handled')).toBeInTheDocument()
    expect(await screen.findByText('North contract')).toBeInTheDocument()
    expect(
      screen.getByText('The item leaves your inbox and will not come back.'),
    ).toBeInTheDocument()
    expect(third.container.textContent).not.toContain('mail.file')
  })

  it('says the draft was saved but not opened and offers Show draft when the hand-off failed', async () => {
    // pins: a saved-but-not-opened draft is neither success nor silence, and the file is reachable
    approveAction.mockResolvedValue({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'saved' },
    })
    render(<AskApprovalCard proposal={sendProposal('Body text')} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(
      await screen.findByText('Draft saved, but your mail app did not open'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show draft' }))
    expect(showDraft).toHaveBeenCalledWith({ proposalId: proposal.proposalId })
  })

  it('says so when the draft file could not be shown', async () => {
    // pins: a failed reveal is not silent
    approveAction.mockResolvedValue({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'saved' },
    })
    showDraft.mockResolvedValueOnce({ ok: true, data: { shown: false } })
    render(<AskApprovalCard proposal={sendProposal('Body text')} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Show draft' }))
    expect(await screen.findByText('The draft file could not be shown')).toBeInTheDocument()
  })

  it('offers Show draft after an executed draft and calls the bridge on click', async () => {
    // pins: the executed state keeps the file reachable
    approveAction.mockResolvedValue({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'executed' },
    })
    render(<AskApprovalCard proposal={sendProposal('Body text')} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(await screen.findByText('Draft opened in your mail app')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show draft' }))
    expect(showDraft).toHaveBeenCalledWith({ proposalId: proposal.proposalId })
  })

  it('offers Show draft when a duplicate receipt reports unavailable', async () => {
    // pins: the path is registered before the receipt, so unavailable is not final
    approveAction.mockResolvedValue({
      ok: false,
      error: { code: 'ACTION_UNAVAILABLE', message: 'This proposal is no longer available.' },
    })
    render(<AskApprovalCard proposal={sendProposal('Body text')} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(await screen.findByText('This proposal is no longer available')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show draft' }))
    expect(showDraft).toHaveBeenCalledWith({ proposalId: proposal.proposalId })
  })

  it('offers Show draft after a failed approval, because the draft may already be saved', async () => {
    // pins: a saved draft stays reachable whatever the reported outcome
    approveAction.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    render(<AskApprovalCard proposal={sendProposal('Body text')} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(await screen.findByText('The action could not be completed')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show draft' }))
    expect(showDraft).toHaveBeenCalledWith({ proposalId: proposal.proposalId })
  })

  it('says Filed as handled and that the item leaves the inbox and will not come back', async () => {
    // pins: the file consequence is stated before and after the approval
    approveAction.mockResolvedValue({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'executed' },
    })
    render(<AskApprovalCard proposal={fileProposal()} />)
    expect(
      screen.getByText('The item leaves your inbox and will not come back.'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(await screen.findByText('Filed as handled')).toBeInTheDocument()
    expect(
      screen.getByText('The item leaves your inbox and will not come back.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show draft' })).not.toBeInTheDocument()
  })
})
