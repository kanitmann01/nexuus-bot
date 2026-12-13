// #260: the approval card carries mail proposals in human words. Before
// approval it shows a bounded preview with Approve and Dismiss only; after
// approval of a send or reply it shows the full subject and body with Copy
// buttons, so the owner can paste them into Outlook.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  },
})
const fileProposal = () => ({
  ...proposal,
  action: 'mail.file' as const,
  params: { itemId: item.id },
})

const approveAction = vi.fn()
const dismissAction = vi.fn(async () => ({
  ok: true as const,
  data: { proposalId: proposal.proposalId, status: 'dismissed' as const },
}))
const listInbox = vi.fn<() => Promise<InboxListResult>>()
const writeText = vi.fn(async (_text: string) => {})

beforeEach(() => {
  approveAction.mockReset()
  dismissAction.mockClear()
  listInbox.mockReset().mockResolvedValue({ ok: true, data: [item] })
  writeText.mockClear().mockResolvedValue(undefined)
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      listInbox,
      listCommitments: vi.fn(),
      approveAction,
      dismissAction,
    },
  })
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
})

describe('AskApprovalCard with a mail proposal', () => {
  it('names send, reply and file in human words and shows recipient, subject and a bounded body preview, never raw JSON', async () => {
    // pins: informed consent without raw action JSON, and the preview stays bounded
    const long = 'x'.repeat(MAIL_PREVIEW_MAX + 100)
    const first = render(<AskApprovalCard proposal={sendProposal(long)} />)
    expect(screen.getByText('Draft an email')).toBeInTheDocument()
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

  it('shows no Copy buttons before approval', async () => {
    // pins: copying is post-approval only, on the executed card
    render(<AskApprovalCard proposal={sendProposal('Body text')} />)
    expect(screen.queryByRole('button', { name: 'Copy subject' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy body' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
  })

  it('says Email ready to copy after an approved send and copies the full subject and body', async () => {
    // pins: the full body (not the 400 preview) is shown and copied exactly
    const body = `Line one. ${'x'.repeat(MAIL_PREVIEW_MAX + 100)}`
    approveAction.mockResolvedValue({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'executed' },
    })
    render(<AskApprovalCard proposal={sendProposal(body)} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(await screen.findByText('Email ready to copy')).toBeInTheDocument()
    // The full body replaces the truncated preview.
    expect(screen.getByText(body)).toBeInTheDocument()
    expect(screen.queryByText(`${'x'.repeat(MAIL_PREVIEW_MAX)}…`)).not.toBeInTheDocument()

    const subjectButton = screen.getByRole('button', { name: 'Copy subject' })
    fireEvent.click(subjectButton)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Plan for Tuesday'))
    await waitFor(() => expect(subjectButton).toHaveTextContent('Copied'))

    const bodyButton = screen.getByRole('button', { name: 'Copy body' })
    fireEvent.click(bodyButton)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(body))
    await waitFor(() => expect(bodyButton).toHaveTextContent('Copied'))
  })

  it('says Reply ready to copy after an approved reply and copies the resolved subject and full body', async () => {
    // pins: a reply copies the Re: subject without a prefix and the full body
    const body = `Thanks. ${'y'.repeat(MAIL_PREVIEW_MAX + 50)}`
    approveAction.mockResolvedValue({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'executed' },
    })
    render(<AskApprovalCard proposal={replyProposal(body)} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(await screen.findByText('Reply ready to copy')).toBeInTheDocument()
    expect(screen.getByText(/To: Priya Sharma <priya@example\.com>/)).toBeInTheDocument()
    expect(screen.getByText(body)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Copy subject' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Re: North contract'))
    fireEvent.click(screen.getByRole('button', { name: 'Copy reply' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(body))
    expect(screen.getByRole('button', { name: 'Copy reply' })).toHaveTextContent('Copied')
  })

  it('never reports Copied when the clipboard refuses, and tells the owner to copy by hand', async () => {
    // pins: a rejected clipboard (and a refused fallback) is honest failure
    writeText.mockRejectedValue(new Error('denied'))
    const execCommand = vi.fn(() => false)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    approveAction.mockResolvedValue({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'executed' },
    })
    try {
      render(<AskApprovalCard proposal={sendProposal('Body text')} />)
      fireEvent.click(screen.getByRole('button', { name: /approve/i }))
      expect(await screen.findByText('Email ready to copy')).toBeInTheDocument()
      const bodyButton = screen.getByRole('button', { name: 'Copy body' })
      fireEvent.click(bodyButton)
      await waitFor(() => expect(bodyButton).toHaveTextContent('Copy failed'))
      expect(bodyButton).not.toHaveTextContent('Copied')
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not copy to the clipboard; select the text and copy it yourself.',
      )
    } finally {
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: undefined,
      })
    }
  })

  it('says Filed as handled and that the item leaves the inbox and will not come back, with no Copy buttons', async () => {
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
    expect(screen.queryByRole('button', { name: 'Copy subject' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy reply' })).not.toBeInTheDocument()
  })
})
