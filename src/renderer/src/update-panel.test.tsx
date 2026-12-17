import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { UpdatePanel } from './update-panel'

const setup = (
  state: object = { status: 'idle', version: null },
  platform = 'win32',
  configured = true,
  previousVersion?: string,
) => {
  const ok = (data: unknown) => Promise.resolve({ ok: true, data })
  const desk = {
    getVersion: vi.fn(() => ok({ version: '1.2.3', platform })),
    getUpdateChannel: vi.fn(() => ok({ channel: 'alpha' })),
    getUpdateState: vi.fn(() => ok(state)),
    getUpdateFeed: vi.fn(() =>
      ok({
        configured,
        host: configured ? 'updates.example.com' : null,
        installSupported: platform !== 'darwin',
        previousVersion,
      }),
    ),
    checkForUpdate: vi.fn(() => ok({ status: 'not-available', version: null })),
    downloadUpdate: vi.fn(() => ok({ status: 'downloaded', version: '2' })),
    rollbackUpdate: vi.fn(() => ok({ status: 'idle', version: null })),
    installUpdate: vi.fn(() => ok({ status: 'idle', version: null })),
    setUpdateChannel: vi.fn((channel: string) => ok({ channel })),
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  const onDismiss = vi.fn()
  const result = render(<UpdatePanel dismissedUpdateVersion={null} onDismiss={onDismiss} />)
  return { desk, onDismiss, ...result }
}
afterEach(() => vi.useRealTimers())

it('only reads on mount and never starts a timed check', async () => {
  vi.useFakeTimers()
  const { desk, container } = setup()
  await act(async () => {
    await Promise.resolve()
    vi.advanceTimersByTime(3600000)
  })
  expect(container.firstChild).toHaveAttribute('data-update-state', 'idle')
  expect(desk.getVersion).toHaveBeenCalledOnce()
  expect(desk.getUpdateChannel).toHaveBeenCalledOnce()
  expect(desk.getUpdateState).toHaveBeenCalledOnce()
  expect(desk.getUpdateFeed).toHaveBeenCalledOnce()
  expect(desk.checkForUpdate).not.toHaveBeenCalled()
  expect(desk.downloadUpdate).not.toHaveBeenCalled()
  expect(desk.installUpdate).not.toHaveBeenCalled()
  expect(desk.setUpdateChannel).not.toHaveBeenCalled()
})

it('shows release notes as text and dismisses the offer across a remount', async () => {
  const state = {
    status: 'available',
    version: '2',
    releaseNotes: '<b>hello</b>',
    releaseDate: '2026-12-08T00:00:00.000Z',
  }
  const { onDismiss, container, unmount } = setup(state)
  expect(await screen.findByText('<b>hello</b>')).toBeInTheDocument()
  expect(container.querySelector('b')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(onDismiss).toHaveBeenCalledWith('2')
  unmount()
  render(<UpdatePanel dismissedUpdateVersion="2" onDismiss={onDismiss} />)
  await screen.findByText('Version 1.2.3')
  expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
})

it('does not offer installation on macOS', async () => {
  const { desk } = setup({ status: 'downloaded', version: '2' }, 'darwin')
  expect(
    await screen.findByText('This build cannot install or roll back updates from Settings.'),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Install and restart' })).toBeNull()
  expect(desk.installUpdate).not.toHaveBeenCalled()
})

it('explicitly checks a configured feed', async () => {
  const { desk, container } = setup()
  fireEvent.click(await screen.findByRole('button', { name: 'Check for updates' }))
  expect(await screen.findByText('You are up to date.')).toBeInTheDocument()
  expect(container.firstChild).toHaveAttribute('data-update-state', 'not-available')
  expect(desk.checkForUpdate).toHaveBeenCalledOnce()
})

it.each(['checking', 'downloading'] as const)(
  'renders %s without action buttons',
  async (status) => {
    const { container } = setup({ status, version: status === 'downloading' ? '2' : null })
    expect(
      await screen.findByText(status === 'checking' ? 'Checking...' : 'Downloading...'),
    ).toBeInTheDocument()
    expect(container.firstChild).toHaveAttribute('data-update-state', status)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  },
)

it('reports a fixed error and restores the state after a failed check', async () => {
  const { desk, container } = setup()
  desk.checkForUpdate.mockResolvedValueOnce({
    ok: false,
    error: { code: 'UPDATE_CHECK_FAILED', message: 'The update check failed.' },
  } as never)
  fireEvent.click(await screen.findByRole('button', { name: 'Check for updates' }))
  expect(await screen.findByRole('alert')).toHaveAttribute('data-error-code', 'UPDATE_CHECK_FAILED')
  expect(container.firstChild).toHaveAttribute('data-update-state', 'error')
  expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled()
})

it('downloads, installs, and changes the channel only on user action', async () => {
  const { desk, container } = setup({ status: 'available', version: '2' })
  fireEvent.change(await screen.findByRole('combobox', { name: 'Update channel' }), {
    target: { value: 'stable' },
  })
  await act(async () => {
    await Promise.resolve()
  })
  expect(desk.setUpdateChannel).toHaveBeenCalledWith('stable')
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
  await screen.findByText('You are up to date.')
  expect(container.firstChild).toHaveAttribute('data-update-state', 'not-available')
})

it('allows download and supported installation explicitly', async () => {
  const { desk, container } = setup({ status: 'available', version: '2' })
  fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
  const install = await screen.findByRole('button', { name: 'Install and restart' })
  expect(container.firstChild).toHaveAttribute('data-update-state', 'downloaded')
  expect(install).toBeEnabled()
  fireEvent.click(install)
  await act(async () => {
    await Promise.resolve()
  })
  expect(desk.installUpdate).toHaveBeenCalledOnce()
  expect(container.firstChild).toHaveAttribute('data-update-state', 'downloaded')
})

it('shows install errors without leaving the downloaded state', async () => {
  const { desk, container } = setup({ status: 'downloaded', version: '2' })
  desk.installUpdate.mockResolvedValueOnce({
    ok: false,
    error: {
      code: 'UPDATE_INSTALL_UNSUPPORTED',
      message: 'Installing updates is not supported on this build yet.',
    },
  } as never)
  fireEvent.click(await screen.findByRole('button', { name: 'Install and restart' }))
  expect(await screen.findByRole('alert')).toHaveAttribute(
    'data-error-code',
    'UPDATE_INSTALL_UNSUPPORTED',
  )
  expect(container.firstChild).toHaveAttribute('data-update-state', 'error')
  expect(screen.getByRole('button', { name: 'Install and restart' })).toBeInTheDocument()
})

it('restores the offer after a failed download', async () => {
  const { desk } = setup({ status: 'available', version: '2' })
  desk.downloadUpdate.mockResolvedValueOnce({
    ok: false,
    error: { code: 'UPDATE_DOWNLOAD_FAILED', message: 'The update download failed.' },
  } as never)
  fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
  expect(await screen.findByRole('alert')).toHaveAttribute(
    'data-error-code',
    'UPDATE_DOWNLOAD_FAILED',
  )
  expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
})

it('disables checks when not configured', async () => {
  const { container } = setup(undefined, 'win32', false)
  expect(await screen.findByText('Updates are not configured in this build')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Check for updates' })).toBeDisabled()
  expect(container.firstChild).toHaveAttribute('data-update-state', 'not-configured')
})

it.each([
  ['available', 'ROLLBACK_FAILED', 'Download'],
  ['downloaded', 'UPDATE_DOWNLOAD_FAILED', 'Install and restart'],
])(
  'requires a fresh explicit check after a rollback invalidates a %s offer',
  async (status, code, priorAction) => {
    const { desk } = setup({ status, version: '2.0.0' }, 'win32', true, '1.0.0')
    desk.rollbackUpdate.mockResolvedValueOnce({
      ok: false,
      error: { code, message: 'The rollback failed.' },
    } as never)
    desk.getUpdateState.mockResolvedValueOnce({ ok: true, data: { status: 'idle', version: null } })
    desk.checkForUpdate.mockResolvedValueOnce({
      ok: true,
      data: { status: 'available', version: '2.0.0' },
    })
    const rollback = await screen.findByRole('button', { name: 'Roll back to 1.0.0' })
    expect(screen.getByRole('button', { name: priorAction })).toBeVisible()
    fireEvent.click(rollback)
    expect(await screen.findByRole('alert')).toHaveTextContent('Use Check for updates')
    expect(screen.queryByRole('button', { name: priorAction })).not.toBeInTheDocument()
    expect(desk.installUpdate).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
    expect(desk.checkForUpdate).not.toHaveBeenCalled()
    expect(desk.downloadUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByRole('button', { name: 'Download' })).toBeEnabled()
  },
)

it('does not allow a second check to race a resync after a rejected rollback request', async () => {
  const { desk } = setup({ status: 'available', version: '2.0.0' }, 'win32', true, '1.0.0')
  const rollback = await screen.findByRole('button', { name: 'Roll back to 1.0.0' })
  const check = screen.getByRole('button', { name: 'Check for updates' })
  type StateRead = Awaited<ReturnType<typeof desk.getUpdateState>>
  let resolveStaleRead!: (data: StateRead) => void
  const staleRead = new Promise<StateRead>((resolve) => {
    resolveStaleRead = resolve
  })
  desk.rollbackUpdate.mockRejectedValueOnce(new Error('Bridge closed'))
  desk.getUpdateState.mockReturnValueOnce(staleRead)
  desk.checkForUpdate.mockResolvedValueOnce({
    ok: true,
    data: { status: 'available', version: '3.0.0' },
  })

  await act(async () => fireEvent.click(rollback))
  expect(desk.getUpdateState).toHaveBeenCalledTimes(2)
  expect(check).toBeDisabled()
  fireEvent.click(check)
  expect(desk.checkForUpdate).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()

  await act(async () => resolveStaleRead({ ok: true, data: { status: 'idle', version: null } }))
  expect(screen.getByRole('alert')).toHaveTextContent('The main process did not respond.')
  expect(check).toBeEnabled()
  fireEvent.click(check)
  expect(await screen.findByText('New version 3.0.0')).toBeVisible()
  expect(desk.checkForUpdate).toHaveBeenCalledOnce()
})
