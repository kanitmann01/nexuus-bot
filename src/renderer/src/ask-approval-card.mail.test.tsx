// #260: mail proposals on the approval card in human words. Before approval a
// bounded preview with Approve and Dismiss only; after approval of a send or
// reply, the full subject and body with Copy buttons for pasting into Outlook.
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
  reply: { to: 'Priya Sharma <priya@example.com>', subject: 'Re: North contract' },
})
const fileProposal = () => ({
  ...proposal,
  action: 'mail.file' as const,
  params: { itemId: item.id },
})

const approveAction = vi.fn()
const listInbox = vi.fn<() => Promise<InboxListResult>>()
const writeText = vi.fn(async (_text: string) => {})

beforeEach(() => {
  approveAction.mockReset().mockResolvedValue({
    ok: true,
    data: { proposalId: proposal.proposalId, status: 'executed' },
  })
  listInbox.mockReset().mockResolvedValue({ ok: true, data: [item] })
  writeText.mockClear().mockResolvedValue(undefined)
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      listInbox,
      listCommitments: vi.fn(),
      approveAction,
      dismissAction: vi.fn(async () => ({
        ok: true as const,
        data: { proposalId: proposal.proposalId, status: 'dismissed' as const },
      })),
    },
  })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})

const approve = async (name: RegExp = /approve/i): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name }))
}

describe('AskApprovalCard with a mail proposal', () => {
  it('names send, reply and file in human words with recipient, subject and a bounded preview, never raw JSON', async () => {
    const long = 'x'.repeat(MAIL_PREVIEW_MAX + 100)
    const preview = `${'x'.repeat(MAIL_PREVIEW_MAX)}…`
    const first = render(<AskApprovalCard proposal={sendProposal(long)} />)
    expect(screen.getByText('Prepare an email')).toBeInTheDocument()
    expect(screen.getByText(/To: priya@example\.com/)).toBeInTheDocument()
    expect(screen.getByText(/Subject: Plan for Tuesday/)).toBeInTheDocument()
    expect(screen.getByText(preview)).toBeInTheDocument()
    expect(screen.queryByText(long)).not.toBeInTheDocument()
    expect(first.container.textContent).not.toContain('mail.send')
    expect(first.container.textContent).not.toContain('{')
    first.unmount()

    const second = render(<AskApprovalCard proposal={replyProposal('Thanks for the update.')} />)
    expect(screen.getByText('Prepare a reply')).toBeInTheDocument()
    expect(await screen.findByText('North contract')).toBeInTheDocument()
    // The real recipient and subject main resolved, not just the thread id.
    expect(screen.getByText(/To: Priya Sharma <priya@example.com>/)).toBeInTheDocument()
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

  it('shows no Copy buttons before approval', () => {
    render(<AskApprovalCard proposal={sendProposal('Body text')} />)
    expect(screen.queryByRole('button', { name: 'Copy subject' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy body' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
  })

  it('after approval, copies the full subject and full body for a send and a reply', async () => {
    const cases = [
      {
        build: sendProposal(`Line one. ${'x'.repeat(MAIL_PREVIEW_MAX + 100)}`),
        status: 'Email ready to copy',
        subject: 'Plan for Tuesday',
        bodyLabel: 'Copy body',
        to: /To: priya@example\.com/,
      },
      {
        build: replyProposal(`Thanks. ${'y'.repeat(MAIL_PREVIEW_MAX + 50)}`),
        status: 'Reply ready to copy',
        subject: 'Re: North contract',
        bodyLabel: 'Copy reply',
        to: /To: Priya Sharma <priya@example\.com>/,
      },
    ]
    for (const scenario of cases) {
      writeText.mockClear()
      const body = scenario.build.params.body
      const view = render(<AskApprovalCard proposal={scenario.build} />)
      await approve()
      expect(await screen.findByText(scenario.status)).toBeInTheDocument()
      expect(screen.getByText(scenario.to)).toBeInTheDocument()
      // The full body replaces any truncated preview.
      expect(screen.getByText(body)).toBeInTheDocument()
      expect(screen.queryByText(`${'x'.repeat(MAIL_PREVIEW_MAX)}…`)).not.toBeInTheDocument()
      const subjectButton = screen.getByRole('button', { name: 'Copy subject' })
      fireEvent.click(subjectButton)
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(scenario.subject))
      await waitFor(() => expect(subjectButton).toHaveTextContent('Copied'))
      const bodyButton = screen.getByRole('button', { name: scenario.bodyLabel })
      fireEvent.click(bodyButton)
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(body))
      await waitFor(() => expect(bodyButton).toHaveTextContent('Copied'))
      view.unmount()
    }
  })

  it('never reports Copied when the clipboard refuses, and tells the owner to copy by hand', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    const execCommand = vi.fn(() => false)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    try {
      render(<AskApprovalCard proposal={sendProposal('Body text')} />)
      await approve()
      expect(await screen.findByText('Email ready to copy')).toBeInTheDocument()
      const bodyButton = screen.getByRole('button', { name: 'Copy body' })
      fireEvent.click(bodyButton)
      await waitFor(() => expect(bodyButton).toHaveTextContent('Copy failed'))
      expect(bodyButton).not.toHaveTextContent('Copied')
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not copy to the clipboard; select the text and copy it yourself.',
      )
    } finally {
      Object.defineProperty(document, 'execCommand', { configurable: true, value: undefined })
    }
  })

  it('says Filed as handled and that the item leaves the inbox and will not come back, with no Copy buttons', async () => {
    render(<AskApprovalCard proposal={fileProposal()} />)
    expect(
      screen.getByText('The item leaves your inbox and will not come back.'),
    ).toBeInTheDocument()
    await approve()
    expect(await screen.findByText('Filed as handled')).toBeInTheDocument()
    expect(
      screen.getByText('The item leaves your inbox and will not come back.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy subject' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy reply' })).not.toBeInTheDocument()
  })
})
