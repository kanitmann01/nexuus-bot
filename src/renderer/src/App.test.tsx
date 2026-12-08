import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppGetVersionResult, AppInfo, InboxListResult } from '../../shared/ipc-contract'
import { App } from './App'

const appInfo: AppInfo = {
  version: '1.2.3',
  electron: '45.6.1',
  chrome: '140.0.0.0',
  node: '24.0.0',
  platform: 'win32',
}

const getVersion = vi.fn(async (): Promise<AppGetVersionResult> => ({ ok: true, data: appInfo }))
const listInbox = vi.fn(async (): Promise<InboxListResult> => ({ ok: true, data: [] }))

beforeEach(() => {
  getVersion.mockReset()
  getVersion.mockResolvedValue({ ok: true, data: appInfo })
  listInbox.mockReset()
  listInbox.mockResolvedValue({ ok: true, data: [] })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getVersion, listInbox },
  })
})

describe('desk shell', () => {
  it('opens on the desk view with the rail visible', () => {
    render(<App />)

    expect(screen.getByRole('navigation', { name: 'Desk navigation' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Desk' })).toBeInTheDocument()
  })

  it('switches the content area when a rail item is chosen', () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Memory' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Memory' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Memory' })).toHaveAttribute('aria-current', 'page')
  })

  it('renders the inbox store when the inbox rail item is chosen', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))

    expect(await screen.findByText(/The inbox is empty/)).toBeInTheDocument()
    expect(listInbox).toHaveBeenCalledTimes(1)
  })

  it('shows the version reported by the main process in the footer', async () => {
    render(<App />)

    expect(await screen.findByText('Version 1.2.3')).toBeInTheDocument()
    expect(getVersion).toHaveBeenCalledTimes(1)
  })

  it('shows the typed envelope error instead of swallowing it', async () => {
    getVersion.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })

    render(<App />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The request payload is not valid.')
    expect(alert).toHaveAttribute('data-error-code', 'INVALID_PAYLOAD')
    expect(screen.queryByText(/^Version /)).not.toBeInTheDocument()
  })

  it('shows a typed error when the bridge rejects', async () => {
    getVersion.mockRejectedValueOnce(new Error('ipc unavailable in this test'))

    render(<App />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The main process did not respond.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(alert).not.toHaveTextContent('ipc unavailable in this test')
  })
})
