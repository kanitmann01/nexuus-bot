import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DataSourcePickResult,
  DataSourceSetResult,
  SampleDeskClearResult,
  SampleDeskUseResult,
} from '../../shared/ipc-contract'
import { DeskDataRecovery } from './desk-data-recovery'

const pickDataSource = vi.fn<() => Promise<DataSourcePickResult>>(async () => ({
  ok: true,
  data: { path: 'D:/work' },
}))
const setDataSource = vi.fn<() => Promise<DataSourceSetResult>>(async () => ({
  ok: true,
  data: { path: 'D:/work' },
}))
const clearSampleDesk = vi.fn<() => Promise<SampleDeskClearResult>>(async () => ({
  ok: true,
  data: { cleared: true },
}))
const activateSampleDesk = vi.fn<() => Promise<SampleDeskUseResult>>(async () => ({
  ok: true,
  data: { path: 'C:/app/sample-desk', active: true },
}))

beforeEach(() => {
  for (const mock of [pickDataSource, setDataSource, clearSampleDesk, activateSampleDesk]) {
    mock.mockClear()
  }
  pickDataSource.mockResolvedValue({ ok: true, data: { path: 'D:/work' } })
  setDataSource.mockResolvedValue({ ok: true, data: { path: 'D:/work' } })
  clearSampleDesk.mockResolvedValue({ ok: true, data: { cleared: true } })
  activateSampleDesk.mockResolvedValue({
    ok: true,
    data: { path: 'C:/app/sample-desk', active: true },
  })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { pickDataSource, setDataSource, clearSampleDesk, activateSampleDesk },
  })
})

const renderRecovery = () => {
  const onChanged = vi.fn()
  render(<DeskDataRecovery onChanged={onChanged} />)
  return onChanged
}

describe('DeskDataRecovery', () => {
  it('stores a chosen folder, clears samples and reloads', async () => {
    const onChanged = renderRecovery()

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))

    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(setDataSource).toHaveBeenCalledWith('D:/work')
    expect(clearSampleDesk).toHaveBeenCalledTimes(1)
  })

  it('does nothing when the folder picker is cancelled', async () => {
    pickDataSource.mockResolvedValue({ ok: true, data: { path: null } })
    const onChanged = renderRecovery()

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))

    await vi.waitFor(() => expect(pickDataSource).toHaveBeenCalledTimes(1))
    expect(setDataSource).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('names a refused write and leaves the desk as it was', async () => {
    setDataSource.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'That folder cannot be stored.' },
    })
    const onChanged = renderRecovery()

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('That folder cannot be stored.')
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('activates the sample desk and reloads', async () => {
    const onChanged = renderRecovery()

    fireEvent.click(screen.getByRole('button', { name: 'Use the sample desk' }))

    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(activateSampleDesk).toHaveBeenCalledTimes(1)
  })

  it('names a refused sample activation', async () => {
    activateSampleDesk.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'The sample desk is unavailable.' },
    })
    const onChanged = renderRecovery()

    fireEvent.click(screen.getByRole('button', { name: 'Use the sample desk' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('The sample desk is unavailable.')
    expect(onChanged).not.toHaveBeenCalled()
  })
})
