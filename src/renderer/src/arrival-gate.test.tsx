import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import type {
  ArrivalCompleteResult,
  ArrivalGetResult,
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
const getArrivalState = vi.fn(
  async (): Promise<ArrivalGetResult> => ({ ok: true, data: { completed: false } }),
)
const completeArrival = vi.fn(
  async (): Promise<ArrivalCompleteResult> => ({ ok: true, data: { completed: true } }),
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
  hasSecret.mockReset()
  hasSecret.mockResolvedValue({ ok: true, data: { name: AI_KEY_SECRET_NAME, exists: false } })
  setSecret.mockReset()
  setSecret.mockResolvedValue({ ok: true, data: { name: AI_KEY_SECRET_NAME } })
  getArrivalState.mockReset()
  getArrivalState.mockResolvedValue({ ok: true, data: { completed: false } })
  completeArrival.mockReset()
  completeArrival.mockResolvedValue({ ok: true, data: { completed: true } })
  getDataSource.mockReset()
  getDataSource.mockResolvedValue({ ok: true, data: { path: 'C:/nexuus-data', isDefault: true } })
  setDataSource.mockReset()
  setDataSource.mockResolvedValue({ ok: true, data: { path: 'C:/nexuus-data' } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      hasSecret,
      setSecret,
      getArrivalState,
      completeArrival,
      getDataSource,
      setDataSource,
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
    expect(getArrivalState).toHaveBeenCalledTimes(1)
  })

  it('opens the desk when Arrival was completed without a key', async () => {
    getArrivalState.mockResolvedValue({ ok: true, data: { completed: true } })

    renderGate()

    expect(await screen.findByText('Desk shell')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Arrival' })).not.toBeInTheDocument()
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

    // The source must be read before submit: it is disabled while it loads.
    await screen.findByText('C:/nexuus-data')
    fireEvent.change(screen.getByLabelText('AI key'), { target: { value: 'sk-first-run' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enter the desk' }))

    await waitFor(() => expect(screen.getByText('Desk shell')).toBeInTheDocument())
    expect(setSecret).toHaveBeenCalledWith(AI_KEY_SECRET_NAME, 'sk-first-run')
    expect(setDataSource).toHaveBeenCalledWith('C:/nexuus-data')
    expect(completeArrival).toHaveBeenCalledTimes(1)
  })
})
