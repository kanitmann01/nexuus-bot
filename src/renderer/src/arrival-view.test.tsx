import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import type {
  ArrivalCompleteResult,
  DataSourceCheckResult,
  DataSourceGetResult,
  DataSourcePickResult,
  DataSourceSetResult,
  SecretSetResult,
} from '../../shared/ipc-contract'
import { ArrivalView } from './arrival-view'

const defaultPath = 'C:/nexuus-data'
const storedPath = 'D:/stored/data'
const pickedPath = 'D:/work/notes'

const setSecret = vi.fn(
  async (): Promise<SecretSetResult> => ({ ok: true, data: { name: AI_KEY_SECRET_NAME } }),
)
const getDataSource = vi.fn(
  async (): Promise<DataSourceGetResult> => ({
    ok: true,
    data: { path: defaultPath, isDefault: true },
  }),
)
const setDataSource = vi.fn(
  async (): Promise<DataSourceSetResult> => ({ ok: true, data: { path: defaultPath } }),
)
const completeArrival = vi.fn(
  async (): Promise<ArrivalCompleteResult> => ({ ok: true, data: { completed: true } }),
)
const pickDataSource = vi.fn(
  async (): Promise<DataSourcePickResult> => ({ ok: true, data: { path: null } }),
)
const checkDataSource = vi.fn(
  async (): Promise<DataSourceCheckResult> => ({ ok: true, data: { status: 'found' } }),
)

beforeEach(() => {
  localStorage.clear()
  setSecret.mockReset()
  setSecret.mockResolvedValue({ ok: true, data: { name: AI_KEY_SECRET_NAME } })
  getDataSource.mockReset()
  getDataSource.mockResolvedValue({ ok: true, data: { path: defaultPath, isDefault: true } })
  setDataSource.mockReset()
  setDataSource.mockResolvedValue({ ok: true, data: { path: defaultPath } })
  completeArrival.mockReset()
  completeArrival.mockResolvedValue({ ok: true, data: { completed: true } })
  pickDataSource.mockReset()
  pickDataSource.mockResolvedValue({ ok: true, data: { path: null } })
  checkDataSource.mockReset()
  checkDataSource.mockResolvedValue({ ok: true, data: { status: 'found' } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      setSecret,
      completeArrival,
      getDataSource,
      setDataSource,
      pickDataSource,
      checkDataSource,
    },
  })
})

const renderArrival = (): Mock<() => void> => {
  const onComplete = vi.fn()
  render(<ArrivalView onComplete={onComplete} />)
  return onComplete
}

const submitWithKey = (key = 'sk-first-run'): void => {
  fireEvent.change(screen.getByLabelText('AI key'), { target: { value: key } })
  fireEvent.click(screen.getByRole('button', { name: 'Enter the desk' }))
}

describe('ArrivalView', () => {
  it('asks for the AI key and shows the data source', async () => {
    renderArrival()

    expect(screen.getByRole('heading', { level: 1, name: 'Arrival' })).toBeInTheDocument()
    const face = document.querySelector('[data-face-slot="rail"]')
    expect(face?.querySelector('.face-box')).toBeInTheDocument()
    expect(face).toHaveAttribute('aria-hidden', 'true')
    expect(face?.querySelectorAll('button, input, [tabindex]')).toHaveLength(0)
    const key = screen.getByLabelText('AI key')
    expect(key).toHaveAttribute('type', 'password')
    expect(key).toHaveAccessibleDescription('Optional')
    expect(screen.queryByText(/Your desk is ready/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Stored encrypted/)).not.toBeInTheDocument()
    expect(await screen.findByText(defaultPath)).toBeInTheDocument()
    expect(screen.queryByText(/The default keeps everything/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeInTheDocument()
  })

  it.each(['', '   '])(
    'enters the desk without a key (%j) and stores only the data source',
    async (key) => {
      const onComplete = renderArrival()
      await screen.findByText(defaultPath)

      if (key) fireEvent.change(screen.getByLabelText('AI key'), { target: { value: key } })
      fireEvent.click(screen.getByRole('button', { name: 'Enter the desk' }))

      await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))
      expect(setSecret).not.toHaveBeenCalled()
      expect(setDataSource).toHaveBeenCalledWith(defaultPath)
      expect(completeArrival).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    },
  )

  it('stores the key through the secret channel and enters the desk', async () => {
    const onComplete = renderArrival()
    await screen.findByText(defaultPath)

    submitWithKey(' sk-first-run ')

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))
    expect(setSecret).toHaveBeenCalledWith(AI_KEY_SECRET_NAME, 'sk-first-run')
    expect(setDataSource).toHaveBeenCalledWith(defaultPath)
    // The key never lands in web storage - only the encrypted secret store gets it.
    expect(localStorage.length).toBe(0)
    expect(JSON.stringify(localStorage)).not.toContain('sk-first-run')
  })

  it('stores a chosen folder as the data source', async () => {
    pickDataSource.mockResolvedValueOnce({ ok: true, data: { path: pickedPath } })
    const onComplete = renderArrival()
    await screen.findByText(defaultPath)

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))
    expect(await screen.findByText(pickedPath)).toBeInTheDocument()

    submitWithKey()

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))
    expect(setDataSource).toHaveBeenCalledWith(pickedPath)
  })

  it('forgets a chosen folder when the default is restored', async () => {
    pickDataSource.mockResolvedValueOnce({ ok: true, data: { path: pickedPath } })
    const onComplete = renderArrival()
    await screen.findByText(defaultPath)

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))
    await screen.findByText(pickedPath)
    fireEvent.click(screen.getByRole('button', { name: 'Use the default folder' }))
    expect(await screen.findByText('Default app data folder')).toBeInTheDocument()

    submitWithKey()

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))
    expect(setDataSource).toHaveBeenCalledWith(null)
  })

  it('keeps an already stored folder when the source is left untouched', async () => {
    getDataSource.mockResolvedValue({
      ok: true,
      data: { path: storedPath, isDefault: false },
    })
    const onComplete = renderArrival()
    await screen.findByText(storedPath)

    submitWithKey()

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))
    expect(setDataSource).toHaveBeenCalledWith(storedPath)
    expect(setDataSource).not.toHaveBeenCalledWith(null)
  })

  it('disables submit while the data source is still loading', () => {
    getDataSource.mockReturnValueOnce(new Promise<DataSourceGetResult>(() => {}))
    renderArrival()

    expect(screen.getByRole('status')).toHaveTextContent('Reading the data source…')
    expect(screen.getByRole('button', { name: 'Enter the desk' })).toBeDisabled()
  })

  it('shows the workbook state in plain words without blocking the desk', async () => {
    checkDataSource.mockResolvedValueOnce({
      ok: true,
      data: { status: 'invalid', reason: 'oversized' },
    })
    renderArrival()
    await screen.findByText(defaultPath)

    expect(await screen.findByText('The workbook here is too large to read.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enter the desk' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeInTheDocument()
    expect(screen.queryByText(/workbook\.csv/)).not.toBeInTheDocument()
    expect(screen.queryByText(/amount_cents/)).not.toBeInTheDocument()
  })

  it('says in plain words when no workbook is in the folder yet', async () => {
    checkDataSource.mockResolvedValueOnce({ ok: true, data: { status: 'missing' } })
    renderArrival()
    await screen.findByText(defaultPath)

    expect(await screen.findByText('No workbook in this folder yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enter the desk' })).toBeEnabled()
  })

  it('checks a chosen folder as soon as it is picked', async () => {
    pickDataSource.mockResolvedValueOnce({ ok: true, data: { path: pickedPath } })
    renderArrival()
    await screen.findByText(defaultPath)

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))
    await screen.findByText(pickedPath)

    await waitFor(() => expect(checkDataSource).toHaveBeenLastCalledWith(pickedPath))
  })

  it('clears the old folder state while the newly chosen folder is checked', async () => {
    checkDataSource.mockResolvedValueOnce({ ok: true, data: { status: 'missing' } })
    let resolveSecond: (result: DataSourceCheckResult) => void = () => {}
    checkDataSource.mockImplementationOnce(
      () =>
        new Promise<DataSourceCheckResult>((resolve) => {
          resolveSecond = resolve
        }),
    )
    pickDataSource.mockResolvedValueOnce({ ok: true, data: { path: pickedPath } })
    renderArrival()
    expect(await screen.findByText('No workbook in this folder yet.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))
    await screen.findByText(pickedPath)

    expect(screen.getByText('Checking the folder…')).toBeInTheDocument()
    expect(screen.queryByText('No workbook in this folder yet.')).not.toBeInTheDocument()

    resolveSecond({ ok: true, data: { status: 'found' } })
    expect(await screen.findByText('Workbook found.')).toBeInTheDocument()
  })

  it('keeps Enter the desk enabled when the check itself fails and retries', async () => {
    checkDataSource.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    renderArrival()
    await screen.findByText(defaultPath)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The app could not complete the request.',
    )
    expect(screen.getByRole('button', { name: 'Enter the desk' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    const found = await screen.findByText('Workbook found.')
    // The retry button is gone; focus lands on the settled row, not BODY.
    expect(found.parentElement).toBe(document.activeElement)
  })

  it('shows a failed data source read with a retry and keeps submit disabled', async () => {
    getDataSource.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    renderArrival()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The app could not complete the request.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(screen.getByRole('button', { name: 'Enter the desk' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText(defaultPath)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enter the desk' })).toBeEnabled()
  })

  it('shows the typed error and stays when the key cannot be stored', async () => {
    setSecret.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INTERNAL', message: 'Secret storage is unavailable on this machine.' },
    })
    const onComplete = renderArrival()
    await screen.findByText(defaultPath)

    submitWithKey()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Secret storage is unavailable on this machine.',
    )
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('shows the typed error and stays when the arrival marker cannot be stored', async () => {
    completeArrival.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INTERNAL', message: 'Arrival state is unavailable.' },
    })
    const onComplete = renderArrival()
    await screen.findByText(defaultPath)

    fireEvent.click(screen.getByRole('button', { name: 'Enter the desk' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Arrival state is unavailable.')
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('shows the typed error and stays when the data source cannot be stored', async () => {
    setDataSource.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    const onComplete = renderArrival()
    await screen.findByText(defaultPath)

    submitWithKey()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The app could not complete the request.',
    )
    expect(onComplete).not.toHaveBeenCalled()
  })
})
