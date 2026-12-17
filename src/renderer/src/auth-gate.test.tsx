import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AuthGate } from './auth-gate'

const ok = (data: unknown) => Promise.resolve({ ok: true as const, data })
const fail = (code: string, message: string) =>
  Promise.resolve({ ok: false as const, error: { code, message } })

const setup = (overrides: Partial<Record<string, ReturnType<typeof vi.fn>>> = {}) => {
  const desk = {
    getAuthState: vi.fn(() => ok({ state: 'locked' })),
    setupProfile: vi.fn(() => ok({ state: 'unlocked' })),
    login: vi.fn(() => ok({ state: 'unlocked' })),
    logout: vi.fn(() => ok({ state: 'locked' })),
    ...overrides,
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  const view = render(
    <AuthGate>
      {(onLogout) => (
        <button type="button" onClick={() => void onLogout()}>
          Desk content
        </button>
      )}
    </AuthGate>,
  )
  return { desk, ...view }
}

it('creates a profile, rejects a mismatch, and mounts the desk after setup', async () => {
  const { desk } = setup({
    getAuthState: vi.fn(() => ok({ state: 'setup-required' })),
  })
  const pass = await screen.findByLabelText('Passphrase')
  const confirm = screen.getByLabelText('Confirm passphrase')
  fireEvent.change(pass, { target: { value: 'correct horse battery' } })
  fireEvent.change(confirm, { target: { value: 'different passphrase' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create profile and open desk' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('The passphrases do not match.')
  expect(desk.setupProfile).not.toHaveBeenCalled()

  fireEvent.change(confirm, { target: { value: 'correct horse battery' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create profile and open desk' }))
  expect(await screen.findByRole('button', { name: 'Desk content' })).toBeInTheDocument()
  expect(desk.setupProfile).toHaveBeenCalledWith({ passphrase: 'correct horse battery' })
})

it('shows the main error for a wrong passphrase and unlocks on the next try', async () => {
  const login = vi
    .fn()
    .mockImplementationOnce(() => fail('AUTH_FAILED', 'That passphrase is not correct.'))
    .mockImplementationOnce(() => ok({ state: 'unlocked' }))
  const { desk } = setup({ login })
  fireEvent.change(await screen.findByLabelText('Passphrase'), {
    target: { value: 'wrong passphrase' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Unlock desk' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('That passphrase is not correct.')

  fireEvent.change(screen.getByLabelText('Passphrase'), {
    target: { value: 'correct horse battery' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Unlock desk' }))
  expect(await screen.findByRole('button', { name: 'Desk content' })).toBeInTheDocument()
  expect(desk.login).toHaveBeenCalledTimes(2)
})

it('unmounts the desk on logout and returns to the login view', async () => {
  const { desk } = setup({ getAuthState: vi.fn(() => ok({ state: 'unlocked' })) })
  fireEvent.click(await screen.findByRole('button', { name: 'Desk content' }))
  expect(await screen.findByRole('heading', { name: 'Unlock your desk' })).toBeInTheDocument()
  expect(desk.logout).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name: 'Desk content' })).not.toBeInTheDocument()
})

it('keeps the desk mounted when logout reports an error', async () => {
  const { desk } = setup({
    getAuthState: vi.fn(() => ok({ state: 'unlocked' })),
    logout: vi.fn(() => fail('INTERNAL', 'The main process did not respond.')),
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Desk content' }))
  await waitFor(() => expect(desk.logout).toHaveBeenCalledOnce())
  expect(screen.getByRole('button', { name: 'Desk content' })).toBeInTheDocument()
})

it('retries a failed auth status request', async () => {
  const getAuthState = vi
    .fn()
    .mockImplementationOnce(() => Promise.reject(new Error('bridge down')))
    .mockImplementationOnce(() => ok({ state: 'unlocked' }))
  setup({ getAuthState })
  expect(await screen.findByRole('alert')).toHaveTextContent('did not respond')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('button', { name: 'Desk content' })).toBeInTheDocument()
  expect(getAuthState).toHaveBeenCalledTimes(2)
})
