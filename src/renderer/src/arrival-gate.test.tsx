import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import type {
  ArrivalCompleteResult,
  ArrivalGetResult,
  DataSourceCheckResult,
  DataSourceGetResult,
  DataSourceSetResult,
  SecretHasResult,
  SecretSetResult,
} from '../../shared/ipc-contract'
import { FirstRunGate } from './arrival-gate'

const hasSecret = vi.fn(
  async (): Promise<SecretHasResult> => ({
    ok: true,
    data: { name: AI_KEY_SECRET_NAME, exists: false },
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
const checkDataSource = vi.fn(
  async (): Promise<DataSourceCheckResult> => ({ ok: true, data: { status: 'missing' } }),
)
const getArrivalState = vi.fn(
  async (): Promise<ArrivalGetResult> => ({ ok: true, data: { completed: false } }),
)
const completeArrival = vi.fn(
  async (): Promise<ArrivalCompleteResult> => ({ ok: true, data: { completed: true } }),
)

beforeEach(() => {
  hasSecret.mockReset()
  hasSecret.mockResolvedValue({ ok: true, data: { name: AI_KEY_SECRET_NAME, exists: false } })
  setSecret.mockReset()
  setSecret.mockResolvedValue({ ok: true, data: { name: AI_KEY_SECRET_NAME } })
  getDataSource.mockReset()
  getDataSource.mockResolvedValue({ ok: true, data: { path: 'C:/nexuus-data', isDefault: true } })
  setDataSource.mockReset()
  setDataSource.mockResolvedValue({ ok: true, data: { path: 'C:/nexuus-data' } })
  checkDataSource.mockReset()
  checkDataSource.mockResolvedValue({ ok: true, data: { status: 'missing' } })
  getArrivalState.mockReset()
  getArrivalState.mockResolvedValue({ ok: true, data: { completed: false } })
  completeArrival.mockReset()
  completeArrival.mockResolvedValue({ ok: true, data: { completed: true } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      hasSecret,
      setSecret,
      getArrivalState,
      completeArrival,
      getDataSource,
      setDataSource,
      checkDataSource,
      pickDataSource: vi.fn(),
    },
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
    expect(hasSecret).toHaveBeenCalledWith(AI_KEY_SECRET_NAME)
  })

  it('goes straight to the desk when an AI key exists', async () => {
    hasSecret.mockResolvedValue({
      ok: true,
      data: { name: AI_KEY_SECRET_NAME, exists: true },
    })

    renderGate()

    expect(await screen.findByText('Desk shell')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Arrival' })).not.toBeInTheDocument()
  })

  it('shows the typed error and retries the check', async () => {
    hasSecret
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { name: AI_KEY_SECRET_NAME, exists: true },
      })

    renderGate()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The app could not complete the request.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Desk shell')).toBeInTheDocument()
    expect(hasSecret).toHaveBeenCalledTimes(2)
  })

  it('enters the desk after Arrival stores the key and the data source', async () => {
    renderGate()

    fireEvent.change(await screen.findByLabelText('AI key'), { target: { value: 'sk-first-run' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enter the desk' }))

    await waitFor(() => expect(screen.getByText('Desk shell')).toBeInTheDocument())
    expect(setSecret).toHaveBeenCalledWith(AI_KEY_SECRET_NAME, 'sk-first-run')
    expect(setDataSource).toHaveBeenCalledWith('C:/nexuus-data')
  })
})
