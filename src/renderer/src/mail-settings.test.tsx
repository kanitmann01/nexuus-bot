import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  MailConnectResult,
  MailDownloadFlowResult,
  MailGetStateResult,
  MailStateViewIpc,
} from '../../shared/ipc-contract'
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
  importUrl: 'https://make.powerautomate.com/',
  signInUrl: 'https://make.powerautomate.com/',
  selfAddress: '',
  observedOutbound: false,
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

const templated: MailStateViewIpc = { ...unconfigured, templateUrl: 'https://t' }

const getMailState = vi.fn<() => Promise<MailGetStateResult>>(async () => ({
  ok: true,
  data: unconfigured,
}))
const connectMail = vi.fn<() => Promise<MailConnectResult>>(async () => ({
  ok: true,
  data: { opened: true, packagePath: 'C:/Downloads/nexuus-mail-flow.zip' },
}))
const downloadMailFlow = vi.fn<() => Promise<MailDownloadFlowResult>>(async () => ({
  ok: true,
  data: { saved: true, path: 'C:/Downloads/nexuus-mail-flow.zip' },
}))
const pickMailFolder = vi.fn(async () => ({ ok: true as const, data: watching }))

beforeEach(() => {
  getMailState.mockReset().mockResolvedValue({ ok: true, data: unconfigured })
  connectMail.mockClear()
  downloadMailFlow.mockClear().mockResolvedValue({
    ok: true,
    data: { saved: true, path: 'C:/Downloads/nexuus-mail-flow.zip' },
  })
  pickMailFolder.mockClear()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      getMailState,
      connectMail,
      downloadMailFlow,
      pickMailFolder,
      onMailChanged: () => () => {},
    },
  })
})

describe('MailSettings', () => {
  it('keeps one short line about the OneDrive copy and no Outlook claim', async () => {
    render(<MailSettings />)
    expect(await screen.findByText(/Waiting for OneDrive/)).toBeInTheDocument()
    expect(
      screen.getByText(
        'The flow keeps a full copy of each message in OneDrive, and Nexuus reads only the headers.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/connected to Outlook/i)).not.toBeInTheDocument()
  })

  it('saves the flow package from the Download flow button', async () => {
    render(<MailSettings />)
    await screen.findByText(/Waiting for OneDrive/)
    fireEvent.click(screen.getByRole('button', { name: 'Download flow' }))
    await waitFor(() => expect(downloadMailFlow).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('The flow package was saved to Downloads.')).toBeInTheDocument()
    expect(connectMail).not.toHaveBeenCalled()
  })

  it('has one Connect action that hands off to Power Automate', async () => {
    render(<MailSettings />)
    await screen.findByText(/Waiting for OneDrive/)
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(connectMail).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByText(
        /The flow package was written to Downloads and its folder was opened/,
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/open on the template/)).not.toBeInTheDocument()
  })

  it('reports what Connect actually did when the package could not be written', async () => {
    connectMail.mockResolvedValueOnce({
      ok: true,
      data: { opened: true, packagePath: null },
    })
    render(<MailSettings />)
    await screen.findByText(/Waiting for OneDrive/)
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The flow package could not be written to Downloads.')
    expect(alert).toHaveTextContent(
      /Power Automate is open in your browser; in My flows choose Import/,
    )
  })

  it('shows only the template line once one is published', async () => {
    getMailState.mockResolvedValue({ ok: true, data: templated })
    render(<MailSettings />)
    await screen.findByText(/Waiting for OneDrive/)
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      /^Power Automate is open on the template\.$/,
    )
  })

  it('shows the watching status and keeps Change folder as the escape hatch', async () => {
    getMailState.mockResolvedValue({ ok: true, data: watching })
    render(<MailSettings />)
    expect(await screen.findByText(/Watching/)).toHaveTextContent(
      '3 messages read, 2 items added to your Inbox',
    )
    expect(screen.getByText(/1 file could not be read/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Change folder' }))
    await waitFor(() => expect(pickMailFolder).toHaveBeenCalledTimes(1))
  })

  it('says detection is off when no self address is set', async () => {
    render(<MailSettings />)
    expect(await screen.findByText(/detection is off/)).toBeInTheDocument()
  })

  it('says the flow is saving only incoming mail when self is set but no outbound was observed', async () => {
    getMailState.mockResolvedValue({
      ok: true,
      data: { ...watching, selfAddress: 'jane@example.com', observedOutbound: false },
    })
    render(<MailSettings />)
    expect(await screen.findByText(/saving only incoming mail/)).toBeInTheDocument()
    expect(screen.getByText(/cannot tell whether you replied/)).toBeInTheDocument()
  })

  it('instructs importing both flows into the same folder', async () => {
    render(<MailSettings />)
    await screen.findByText(/Waiting for OneDrive/)
    expect(document.body.textContent).toContain('Import both flows')
    expect(document.body.textContent).toContain('Sent Items flow')
    expect(document.body.textContent).toContain('same folder')
  })

  it('saves the self address through the settings bridge', async () => {
    const setSetting = vi.fn(async () => ({
      ok: true as const,
      data: { key: 'mail_self_address', kind: 'text' as const, value: 'jane@example.com' },
    }))
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: {
        getMailState,
        connectMail,
        downloadMailFlow,
        pickMailFolder,
        setSetting,
        onMailChanged: () => () => {},
      },
    })
    render(<MailSettings />)
    await screen.findByText(/Waiting for OneDrive/)
    fireEvent.change(screen.getByLabelText(/Your email address/), {
      target: { value: 'jane@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save address' }))
    await waitFor(() =>
      expect(setSetting).toHaveBeenCalledWith({
        key: 'mail_self_address',
        value: 'jane@example.com',
      }),
    )
    expect(await screen.findByText('Your email address was saved.')).toBeInTheDocument()
  })

  it('rechecks outbound mail right after saving the address, so the gate copy is fresh', async () => {
    const setSetting = vi.fn(async () => ({
      ok: true as const,
      data: { key: 'mail_self_address', kind: 'text' as const, value: 'jane@example.com' },
    }))
    const pollMail = vi.fn(async () => ({
      ok: true as const,
      data: { ...watching, selfAddress: 'jane@example.com', observedOutbound: true },
    }))
    getMailState.mockResolvedValue({ ok: true, data: watching })
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: {
        getMailState,
        connectMail,
        downloadMailFlow,
        pickMailFolder,
        setSetting,
        pollMail,
        onMailChanged: () => () => {},
      },
    })
    render(<MailSettings />)
    expect(await screen.findByText(/detection is off/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/Your email address/), {
      target: { value: 'jane@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save address' }))
    await waitFor(() => expect(pollMail).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/detection is on/)).toBeInTheDocument()
    expect(screen.queryByText(/saving only incoming mail/)).not.toBeInTheDocument()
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
