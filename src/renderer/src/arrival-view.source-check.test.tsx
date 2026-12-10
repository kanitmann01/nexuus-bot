import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DataSourceCheckResult, DataSourceGetResult } from '../../shared/ipc-contract'
import { ArrivalView } from './arrival-view'

const defaultPath = 'C:/nexuus-data'

const getDataSource = vi.fn(
  async (): Promise<DataSourceGetResult> => ({
    ok: true,
    data: { path: defaultPath, isDefault: true },
  }),
)
const checkDataSource = vi.fn(
  async (): Promise<DataSourceCheckResult> => ({
    ok: true,
    data: { status: 'found' },
  }),
)

beforeEach(() => {
  getDataSource.mockReset()
  getDataSource.mockResolvedValue({ ok: true, data: { path: defaultPath, isDefault: true } })
  checkDataSource.mockReset()
  checkDataSource.mockResolvedValue({ ok: true, data: { status: 'found' } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getDataSource, checkDataSource },
  })
})

const renderArrival = (): void => {
  render(<ArrivalView onComplete={vi.fn()} />)
}

describe('SourceCheck live region and focus', () => {
  it('keeps one status node and swaps its text as the check settles', async () => {
    let settle: (result: DataSourceCheckResult) => void = () => {}
    checkDataSource.mockImplementationOnce(
      () =>
        new Promise<DataSourceCheckResult>((resolve) => {
          settle = resolve
        }),
    )
    renderArrival()
    await screen.findByText(defaultPath)

    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Checking the folder…')

    await act(async () => {
      settle({ ok: true, data: { status: 'missing' } })
    })

    expect(screen.getByRole('status')).toBe(status)
    expect(status).toHaveTextContent('No workbook in this folder yet.')
  })

  it('keeps focus on the row while a retry is in flight', async () => {
    checkDataSource.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    let settle: (result: DataSourceCheckResult) => void = () => {}
    checkDataSource.mockImplementationOnce(
      () =>
        new Promise<DataSourceCheckResult>((resolve) => {
          settle = resolve
        }),
    )
    renderArrival()
    await screen.findByRole('alert')

    const retry = screen.getByRole('button', { name: 'Try again' })
    retry.focus()
    fireEvent.click(retry)

    expect(screen.getByText('Checking the folder…')).toBeInTheDocument()
    const region = screen.getByRole('status').parentElement
    expect(document.activeElement).toBe(region)

    await act(async () => {
      settle({ ok: true, data: { status: 'found' } })
    })
    expect(await screen.findByText('Workbook found.')).toBeInTheDocument()
    expect(document.activeElement).toBe(region)
  })
})
