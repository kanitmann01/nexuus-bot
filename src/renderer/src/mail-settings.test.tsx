import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailGetStateResult, MailStateViewIpc } from '../../shared/ipc-contract'
import { MailSettings } from './mail-settings'

const unconfigured: MailStateViewIpc = {
  status: {
    state: 'unconfigured',
    folder: null,
    checkedAt: null,
    messages: 0,
    unparsed: 0,
    filed: 0,
    lastError: '',
  },
  templateUrl: '',
  importUrl: 'https://make.powerautomate.com/import',
  signInUrl: 'https://make.powerautomate.com/',
}

const watching: MailStateViewIpc = {
  ...unconfigured,
  status: {
    state: 'watching',
    folder: 'C:/Users/me/Nexuus Mail',
    checkedAt: Date.parse('2026-12-09T10:00:00Z'),
    messages: 3,
    unparsed: 1,
    filed: 2,
    lastError: '',
  },
}

const getMailState = vi.fn<() => Promise<MailGetStateResult>>(async () => ({
  ok: true,
  data: unconfigured,
}))
const connectMail = vi.fn(async () => ({
  ok: true as const,
  data: { opened: true, packagePath: 'C:/Downloads/nexuus-mail-flow.zip' },
}))
const pickMailFolder = vi.fn(async () => ({ ok: true as const, data: watching }))

beforeEach(() => {
  getMailState.mockReset().mockResolvedValue({ ok: true, data: unconfigured })
  connectMail.mockClear()
  pickMailFolder.mockClear()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getMailState, connectMail, pickMailFolder, onMailChanged: () => () => {} },
  })
})

describe('MailSettings', () => {
  it('explains the OneDrive folder design and never claims an Outlook connection', async () => {
    render(<MailSettings />)
    expect(await screen.findByText(/Waiting for OneDrive/)).toBeInTheDocument()
    expect(screen.getByText(/never signs in to Outlook/)).toBeInTheDocument()
    expect(screen.getByText(/never stores a message body/)).toBeInTheDocument()
    expect(screen.queryByText(/connected to Outlook/i)).not.toBeInTheDocument()
  })

  it('has one Connect action that hands off to Power Automate', async () => {
    render(<MailSettings />)
    await screen.findByText(/Waiting for OneDrive/)
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(connectMail).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByText(/Import the flow package that was saved to Downloads/),
    ).toBeInTheDocument()
  })

  it('shows the watching status and keeps Change folder as the escape hatch', async () => {
    getMailState.mockResolvedValue({ ok: true, data: watching })
    render(<MailSettings />)
    expect(await screen.findByText(/Watching/)).toHaveTextContent(
      '3 messages read, 2 inbox lines filed',
    )
    expect(screen.getByText(/1 file could not be read/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Change folder' }))
    await waitFor(() => expect(pickMailFolder).toHaveBeenCalledTimes(1))
  })

  it('shows a typed envelope error from the bridge', async () => {
    getMailState.mockResolvedValue({
      ok: false,
      error: { code: 'MAIL_FOLDER_MISSING', message: "Nexuus can't find your mail folder." },
    })
    render(<MailSettings />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'MAIL_FOLDER_MISSING')
    expect(alert).toHaveTextContent("Nexuus can't find your mail folder.")
  })
})
