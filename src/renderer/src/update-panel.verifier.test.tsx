// Independent verifier tests for #60 (written from spec-60-interfaces.md, not the implementation).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { UpdatePanel } from './update-panel'

const ok = (data: unknown) => Promise.resolve({ ok: true, data })
const mount = (
  state: object,
  opts: { platform?: string; dismissed?: string | null; overrides?: Record<string, unknown> } = {},
) => {
  const desk = {
    getVersion: vi.fn(() => ok({ version: '1.0.0', platform: opts.platform ?? 'linux' })),
    getUpdateChannel: vi.fn(() => ok({ channel: 'alpha' })),
    getUpdateState: vi.fn(() => ok(state)),
    getUpdateFeed: vi.fn(() => ok({ configured: true, host: 'updates.example.com' })),
    checkForUpdate: vi.fn(() => ok({ status: 'not-available', version: null })),
    downloadUpdate: vi.fn(() => ok({ status: 'downloaded', version: '2' })),
    installUpdate: vi.fn(() => ok({ status: 'idle', version: null })),
    setUpdateChannel: vi.fn((channel: string) => ok({ channel })),
    ...opts.overrides,
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  const onDismiss = vi.fn()
  const view = render(
    <UpdatePanel dismissedUpdateVersion={opts.dismissed ?? null} onDismiss={onDismiss} />,
  )
  return { desk, onDismiss, ...view }
}
afterEach(() => vi.useRealTimers())

it('a dismissal of one version does not hide a newer version', async () => {
  mount({ status: 'available', version: '3' }, { dismissed: '2' })
  expect(await screen.findByRole('button', { name: 'Download' })).toBeInTheDocument()
})

it('never offers a check while downloaded and keeps install enabled on win32/linux', async () => {
  for (const platform of ['win32', 'linux']) {
    const { unmount } = mount({ status: 'downloaded', version: '2' }, { platform })
    expect(await screen.findByRole('button', { name: 'Install and restart' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Check for updates' })).not.toBeInTheDocument()
    unmount()
  }
})

it('install stays disabled and never calls the bridge on darwin, with the one-line reason visible', async () => {
  const { desk } = mount({ status: 'downloaded', version: '2' }, { platform: 'darwin' })
  const button = await screen.findByRole('button', { name: 'Install and restart' })
  expect(button).toBeDisabled()
  fireEvent.click(button)
  expect(desk.installUpdate).not.toHaveBeenCalled()
  expect(screen.getByText(/not supported on this build yet/)).toBeInTheDocument()
})

it('renders hostile release notes and dates as inert text', async () => {
  const notes = '<img src=x onerror="window.__pwn=1"><script>window.__pwn=2</script>'
  const { container } = mount({
    status: 'available',
    version: '2',
    releaseNotes: notes,
    releaseDate: '2026-12-08T00:00:00.000Z',
  })
  expect(await screen.findByText(notes)).toBeInTheDocument()
  expect(container.querySelector('img, script')).toBeNull()
  expect((window as unknown as { __pwn?: number }).__pwn).toBeUndefined()
  expect(container.querySelector('time')).toHaveAttribute('datetime', '2026-12-08T00:00:00.000Z')
})

it('shows the fixed envelope text and code, never a thrown raw message', async () => {
  const { container } = mount(
    { status: 'idle', version: null },
    {
      overrides: {
        checkForUpdate: vi.fn(() => Promise.reject(new Error('ENOTFOUND /Users/me/secret'))),
      },
    },
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Check for updates' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).not.toMatch(/ENOTFOUND|secret/)
  expect(container.firstChild).toHaveAttribute('data-update-state', 'error')
  expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled()
})

it('a failed read on mount is shown with its code and starts nothing', async () => {
  const { desk } = mount(
    { status: 'idle', version: null },
    {
      overrides: {
        getUpdateFeed: vi.fn(() =>
          Promise.resolve({
            ok: false,
            error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
          }),
        ),
      },
    },
  )
  expect(await screen.findByRole('alert')).toHaveAttribute('data-error-code', 'INTERNAL')
  expect(desk.checkForUpdate).not.toHaveBeenCalled()
  expect(desk.downloadUpdate).not.toHaveBeenCalled()
})

it('long idle time (fake timers) triggers no desk call beyond the four mount reads', async () => {
  vi.useFakeTimers()
  const { desk } = mount({ status: 'available', version: '2' })
  await act(async () => {
    await Promise.resolve()
    vi.advanceTimersByTime(7 * 24 * 3600 * 1000)
  })
  const calls = Object.entries(desk).flatMap(([name, fn]) =>
    (fn as ReturnType<typeof vi.fn>).mock.calls.map(() => name),
  )
  expect(calls.sort()).toEqual([
    'getUpdateChannel',
    'getUpdateFeed',
    'getUpdateState',
    'getVersion',
  ])
})

it('reflects each state in data-update-state', async () => {
  const cases: [object, string][] = [
    [{ status: 'idle', version: null }, 'idle'],
    [{ status: 'not-available', version: null }, 'not-available'],
    [{ status: 'available', version: '2' }, 'available'],
    [{ status: 'downloaded', version: '2' }, 'downloaded'],
  ]
  for (const [state, expected] of cases) {
    const { container, unmount } = mount(state)
    await screen.findByText('Version 1.0.0')
    expect(container.firstChild).toHaveAttribute('data-update-state', expected)
    unmount()
  }
})
