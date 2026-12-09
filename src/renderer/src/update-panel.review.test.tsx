// Independent review tests for the c6a48b7 behaviours (#60). Written from the requirements.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
import { UpdatePanel } from './update-panel'

afterEach(cleanup)

const ok = (data: unknown) => Promise.resolve({ ok: true, data })
const install = (opts: {
  platform: string
  status: 'available' | 'downloaded'
  checkResult?: unknown
}) => {
  const desk = {
    getVersion: vi.fn(() => ok({ version: '1.0.0', platform: opts.platform })),
    getUpdateChannel: vi.fn(() => ok({ channel: 'alpha' })),
    getUpdateState: vi.fn(() => ok({ status: opts.status, version: '2.0.0' })),
    getUpdateFeed: vi.fn(() => ok({ configured: true, host: 'updates.example.com' })),
    checkForUpdate: vi.fn(() => ok(opts.checkResult ?? { status: 'available', version: '2.0.0' })),
    downloadUpdate: vi.fn(),
    installUpdate: vi.fn(() => ok({ status: opts.status, version: '2.0.0' })),
    setUpdateChannel: vi.fn(),
    listInbox: vi.fn(() => ok([])),
    getWorkView: vi.fn(() =>
      ok({ generatedAt: 1, note: 'Nothing is waiting.', sources: [], items: [] }),
    ),
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

it.each([
  ['darwin', true],
  ['win32', false],
  ['linux', false],
])(
  'downloaded on %s: unsigned warning always; unsupported line + disabled install only on darwin',
  async (platform, mac) => {
    const desk = install({ platform, status: 'downloaded' })
    const { container } = render(<UpdatePanel dismissedUpdateVersion={null} onDismiss={vi.fn()} />)
    expect(await screen.findByText(/unsigned build/i)).toBeInTheDocument()
    await screen.findByText('Version 1.0.0')
    const button = screen.getByRole('button', { name: 'Install and restart' })
    const unsupported = screen.queryByText(/not supported on this build yet/)
    if (mac) {
      expect(button).toBeDisabled()
      expect(unsupported).toBeInTheDocument()
      fireEvent.click(button)
      expect(desk.installUpdate).not.toHaveBeenCalled()
    } else {
      expect(button).toBeEnabled()
      expect(unsupported).toBeNull()
      fireEvent.click(button)
      await waitFor(() => expect(desk.installUpdate).toHaveBeenCalledOnce())
    }
    expect(container.firstChild).toHaveAttribute('data-update-state', 'downloaded')
  },
)

it('does not show the unsigned warning outside the downloaded state', async () => {
  install({ platform: 'win32', status: 'available' })
  render(<UpdatePanel dismissedUpdateVersion={null} onDismiss={vi.fn()} />)
  await screen.findByRole('button', { name: 'Download' })
  expect(screen.queryByText(/unsigned build/i)).toBeNull()
})

it('explicit Check calls onDismiss(null) before/with the bridge call, Not now passes the version', async () => {
  const desk = install({ platform: 'linux', status: 'available' })
  const onDismiss = vi.fn()
  render(<UpdatePanel dismissedUpdateVersion={null} onDismiss={onDismiss} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
  expect(onDismiss).toHaveBeenLastCalledWith('2.0.0')
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
  expect(onDismiss).toHaveBeenLastCalledWith(null)
  await waitFor(() => expect(desk.checkForUpdate).toHaveBeenCalledOnce())
})

it('Check re-offers the dismissed version in the real App, remount alone does not, and re-dismiss works again', async () => {
  const desk = install({ platform: 'linux', status: 'available' })
  render(<App />)
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
  // remount: still hidden, and no implicit check
  fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  const panel = screen.getByRole('region', { name: 'Updates' })
  await within(panel).findByText('Version 1.0.0')
  expect(within(panel).queryByRole('button', { name: 'Download' })).toBeNull()
  expect(desk.checkForUpdate).not.toHaveBeenCalled()
  // explicit check re-offers
  fireEvent.click(within(panel).getByRole('button', { name: 'Check for updates' }))
  expect(await within(panel).findByRole('button', { name: 'Download' })).toBeEnabled()
  // dismissing the re-offer hides it again across a remount
  fireEvent.click(within(panel).getByRole('button', { name: 'Not now' }))
  fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  const again = screen.getByRole('region', { name: 'Updates' })
  await within(again).findByText('Version 1.0.0')
  expect(within(again).queryByRole('button', { name: 'Download' })).toBeNull()
})

it('a dismissal for an old version does not hide a newer version found by Check', async () => {
  install({
    platform: 'linux',
    status: 'available',
    checkResult: { status: 'available', version: '3.0.0' },
  })
  render(<App />)
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
  expect(await screen.findByText('New version 3.0.0')).toBeInTheDocument()
})
