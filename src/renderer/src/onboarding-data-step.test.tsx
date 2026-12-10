import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DataSourceCheckResult,
  DataSourceGetResult,
  DataSourcePickResult,
  DataSourceSetResult,
  SampleDeskClearResult,
  SampleDeskUseResult,
} from '../../shared/ipc-contract'
import { DataStep } from './onboarding-data-step'

const defaultPath = 'C:/nexuus-data'
const pickedPath = 'D:/work/pipeline'

const getDataSource = vi.fn<() => Promise<DataSourceGetResult>>(async () => ({
  ok: true as const,
  data: { path: defaultPath, isDefault: true },
}))
const checkDataSource = vi.fn<() => Promise<DataSourceCheckResult>>(async () => ({
  ok: true,
  data: { status: 'found' },
}))
const pickDataSource = vi.fn<() => Promise<DataSourcePickResult>>(async () => ({
  ok: true,
  data: { path: pickedPath },
}))
const setDataSource = vi.fn<() => Promise<DataSourceSetResult>>(async () => ({
  ok: true,
  data: { path: pickedPath },
}))
const clearSampleDesk = vi.fn<() => Promise<SampleDeskClearResult>>(async () => ({
  ok: true,
  data: { cleared: false },
}))
const activateSampleDesk = vi.fn<() => Promise<SampleDeskUseResult>>(async () => ({
  ok: true,
  data: { path: 'C:/app/sample-desk', active: true },
}))

beforeEach(() => {
  for (const mock of [
    getDataSource,
    checkDataSource,
    pickDataSource,
    setDataSource,
    clearSampleDesk,
    activateSampleDesk,
  ]) {
    mock.mockClear()
  }
  getDataSource.mockResolvedValue({ ok: true, data: { path: defaultPath, isDefault: true } })
  checkDataSource.mockResolvedValue({ ok: true, data: { status: 'found' } })
  pickDataSource.mockResolvedValue({ ok: true, data: { path: pickedPath } })
  setDataSource.mockResolvedValue({ ok: true, data: { path: pickedPath } })
  clearSampleDesk.mockResolvedValue({ ok: true, data: { cleared: false } })
  activateSampleDesk.mockResolvedValue({
    ok: true,
    data: { path: 'C:/app/sample-desk', active: true },
  })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      getDataSource,
      checkDataSource,
      pickDataSource,
      setDataSource,
      clearSampleDesk,
      activateSampleDesk,
    },
  })
})

const renderStep = () => {
  const onContinue = vi.fn()
  render(<DataStep onContinue={onContinue} />)
  return onContinue
}

describe('DataStep failures', () => {
  it('shows a refused folder pick instead of moving on', async () => {
    pickDataSource.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'The folder picker did not respond.' },
    })
    const onContinue = renderStep()
    await screen.findByText(defaultPath)

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('The folder picker did not respond.')
    expect(onContinue).not.toHaveBeenCalled()
  })

  it('shows a refused data source write and does not continue', async () => {
    setDataSource.mockResolvedValue({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'That folder cannot be stored.' },
    })
    const onContinue = renderStep()
    await screen.findByText(defaultPath)
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))
    await screen.findByText(pickedPath)

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('That folder cannot be stored.')
    expect(onContinue).not.toHaveBeenCalled()
  })

  it('shows a refused sample clear rather than claiming the samples are gone', async () => {
    clearSampleDesk.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'The sample rows could not be cleared.' },
    })
    const onContinue = renderStep()
    await screen.findByText(defaultPath)
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))
    await screen.findByText(pickedPath)

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The sample rows could not be cleared.',
    )
    expect(onContinue).not.toHaveBeenCalled()
  })

  it('shows a refused sample activation', async () => {
    activateSampleDesk.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'The sample desk is unavailable.' },
    })
    const onContinue = renderStep()
    await screen.findByText(defaultPath)

    fireEvent.click(screen.getByRole('button', { name: 'Use the sample desk' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('The sample desk is unavailable.')
    expect(onContinue).not.toHaveBeenCalled()
  })

  it('marks the sample choice as pressed', async () => {
    renderStep()
    await screen.findByText(defaultPath)

    const sample = screen.getByRole('button', { name: 'Use the sample desk' })
    fireEvent.click(sample)

    await waitFor(() => expect(sample).toHaveAttribute('aria-pressed', 'true'))
  })
})
