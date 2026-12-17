import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { UpdatePanel } from './update-panel'

const ok = (data: unknown) => Promise.resolve({ ok: true as const, data })

const setup = (
  options: {
    previous?: string
    platform?: string
    rollback?: ReturnType<typeof vi.fn>
    state?: object
    installSupported?: boolean
  } = {},
) => {
  const desk = {
    getVersion: vi.fn(() =>
      Promise.resolve(ok({ version: '2.0.0', platform: options.platform ?? 'win32' })),
    ),
    getUpdateChannel: vi.fn(() => ok({ channel: 'alpha' })),
    getUpdateState: vi.fn(() => ok(options.state ?? { status: 'idle', version: null })),
    getUpdateFeed: vi.fn(() =>
      ok({
        configured: true,
        host: 'updates.example.com',
        installSupported: options.installSupported ?? options.platform !== 'darwin',
        ...(options.previous ? { previousVersion: options.previous } : {}),
      }),
    ),
    rollbackUpdate: options.rollback ?? vi.fn(() => ok({ status: 'idle', version: null })),
    checkForUpdate: vi.fn(),
    downloadUpdate: vi.fn(),
    installUpdate: vi.fn(),
    setUpdateChannel: vi.fn(),
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  const view = render(<UpdatePanel dismissedUpdateVersion={null} onDismiss={vi.fn()} />)
  return { desk, ...view }
}

it('offers no rollback when no previous version is recorded', async () => {
  setup()
  await screen.findByText('Version 2.0.0')
  expect(screen.queryByRole('button', { name: /Roll back/ })).not.toBeInTheDocument()
})

it('offers rollback to the recorded version and calls the bridge', async () => {
  const { desk } = setup({ previous: '1.0.0' })
  const button = await screen.findByRole('button', { name: 'Roll back to 1.0.0' })
  fireEvent.click(button)
  expect(desk.rollbackUpdate).toHaveBeenCalledOnce()
})

it('shows a typed code when the rollback fails and keeps the panel usable', async () => {
  const rollback = vi.fn(() =>
    Promise.resolve({
      ok: false as const,
      error: { code: 'ROLLBACK_FAILED', message: 'The rollback failed.' },
    }),
  )
  const { container } = setup({ previous: '1.0.0', rollback })
  fireEvent.click(await screen.findByRole('button', { name: 'Roll back to 1.0.0' }))
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveAttribute('data-error-code', 'ROLLBACK_FAILED')
  expect(alert.textContent).not.toMatch(/secret|ENOTFOUND/)
  expect(container.firstChild).toHaveAttribute('data-update-state', 'error')
})

it('does not advertise rollback on builds where installs are unsupported', async () => {
  setup({ previous: '1.0.0', platform: 'darwin' })
  expect(
    await screen.findByText('This build cannot install or roll back updates from Settings.'),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Roll back to 1.0.0' })).toBeNull()
})

it('hides Install and rollback even on a portable build reporting Windows', async () => {
  setup({
    previous: '1.0.0',
    platform: 'win32',
    installSupported: false,
    state: { status: 'downloaded', version: '2.0.0' },
  })
  expect(
    await screen.findByText('This build cannot install or roll back updates from Settings.'),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Install and restart' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Roll back to/ })).toBeNull()
})
