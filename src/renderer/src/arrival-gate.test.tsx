import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import type {
  DataSourceGetResult,
  DataSourceSetResult,
  SecretGetResult,
  SecretSetResult,
} from '../../shared/ipc-contract'
import { FirstRunGate } from './arrival-gate'

const getSecret = vi.fn(
  async (): Promise<SecretGetResult> => ({
    ok: true,
    data: { name: AI_KEY_SECRET_NAME, value: null },
  }),
)
const setSecret = vi.fn(
  async (): Promise<SecretSetResult> => ({ ok: true, data: { name: AI_KEY_SECRET_NAME } }),
)
const getDataSource = vi.fn(
  async (): Promise<DataSourceGetResult> => ({
    ok: true,
    data: { path: 'C:/nexuus-data', isDefault: true },
  }),
)
const setDataSource = vi.fn(
  async (): Promise<DataSourceSetResult> => ({ ok: true, data: { path: 'C:/nexuus-data' } }),
)

beforeEach(() => {
  getSecret.mockReset()
  getSecret.mockResolvedValue({ ok: true, data: { name: AI_KEY_SECRET_NAME, value: null } })
  setSecret.mockReset()
  setSecret.mockResolvedValue({ ok: true, data: { name: AI_KEY_SECRET_NAME } })
  getDataSource.mockReset()
  getDataSource.mockResolvedValue({ ok: true, data: { path: 'C:/nexuus-data', isDefault: true } })
  setDataSource.mockReset()
  setDataSource.mockResolvedValue({ ok: true, data: { path: 'C:/nexuus-data' } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getSecret, setSecret, getDataSource, setDataSource, pickDataSource: vi.fn() },
  })
})

const renderGate = (): void => {
  render(
    <FirstRunGate>
      <p>Desk shell</p>
    </FirstRunGate>,
  )
}

describe('FirstRunGate', () => {
  it('shows Arrival instead of the desk when no AI key is stored', async () => {
    renderGate()

    expect(await screen.findByRole('heading', { level: 1, name: 'Arrival' })).toBeInTheDocument()
    expect(screen.queryByText('Desk shell')).not.toBeInTheDocument()
    expect(getSecret).toHaveBeenCalledWith(AI_KEY_SECRET_NAME)
  })

  it('goes straight to the desk when an AI key exists', async () => {
    getSecret.mockResolvedValue({
      ok: true,
      data: { name: AI_KEY_SECRET_NAME, value: 'sk-already-there' },
    })

    renderGate()

    expect(await screen.findByText('Desk shell')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Arrival' })).not.toBeInTheDocument()
  })

  it('shows the typed error and retries the check', async () => {
    getSecret
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { name: AI_KEY_SECRET_NAME, value: 'sk-already-there' },
      })

    renderGate()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The app could not complete the request.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Desk shell')).toBeInTheDocument()
    expect(getSecret).toHaveBeenCalledTimes(2)
  })

  it('enters the desk after Arrival stores the key and the data source', async () => {
    renderGate()

    fireEvent.change(await screen.findByLabelText('AI key'), { target: { value: 'sk-first-run' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enter the desk' }))

    await waitFor(() => expect(screen.getByText('Desk shell')).toBeInTheDocument())
    expect(setSecret).toHaveBeenCalledWith(AI_KEY_SECRET_NAME, 'sk-first-run')
    expect(setDataSource).toHaveBeenCalledWith(null)
  })
})
