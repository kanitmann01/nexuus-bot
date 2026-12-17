import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { App } from './App'
import { UpdatePanel } from './update-panel'

const setup = (platform: string, status: 'available' | 'downloaded' = 'available') => {
  const ok = (data: unknown) => Promise.resolve({ ok: true, data })
  const state = { status, version: '2.0.0' }
  const desk = {
    getVersion: vi.fn(() => ok({ version: '1.0.0', platform })),
    getUpdateChannel: vi.fn(() => ok({ channel: 'alpha' })),
    getUpdateState: vi.fn(() => ok(state)),
    getUpdateFeed: vi.fn(() =>
      ok({
        configured: true,
        host: 'updates.example.com',
        installSupported: platform !== 'darwin',
      }),
    ),
    checkForUpdate: vi.fn(() => ok({ status: 'available', version: '2.0.0' })),
    downloadUpdate: vi.fn(),
    installUpdate: vi.fn(),
    setUpdateChannel: vi.fn(),
    listInbox: vi.fn(() => ok([])),
    getWorkView: vi.fn(() =>
      ok({ generatedAt: 1, note: 'Nothing is waiting.', sources: [], items: [] }),
    ),
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

it.each(['win32', 'linux'])(
  'shows the unsigned warning and allows install on %s',
  async (platform) => {
    setup(platform, 'downloaded')
    render(<UpdatePanel dismissedUpdateVersion={null} onDismiss={vi.fn()} />)
    expect(await screen.findByText(/unsigned build/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Install and restart' })).toBeEnabled()
  },
)

it('clears the dismissal when the user explicitly checks again', async () => {
  const desk = setup('win32')
  render(<App />)
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
  expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
  expect(await screen.findByRole('button', { name: 'Download' })).toBeEnabled()
  expect(desk.checkForUpdate).toHaveBeenCalledOnce()
})

it('keeps the offer hidden across a Settings remount until checked again', async () => {
  const desk = setup('linux')
  render(<App />)
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
  fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  const panel = screen.getByRole('region', { name: 'Updates' })
  await waitFor(() => expect(within(panel).getByText('Version 1.0.0')).toBeInTheDocument())
  expect(within(panel).queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
  expect(desk.checkForUpdate).not.toHaveBeenCalled()
  fireEvent.click(within(panel).getByRole('button', { name: 'Check for updates' }))
  expect(await within(panel).findByRole('button', { name: 'Download' })).toBeEnabled()
})
