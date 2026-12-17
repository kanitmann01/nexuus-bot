import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArrivalCompleteResult, SettingEntry } from '../../shared/ipc-contract'
import { OnboardingModal } from './onboarding-modal'

const defaultPath = 'C:/nexuus-data'
const pickedPath = 'D:/work/pipeline'

const getDataSource = vi.fn(async () => ({
  ok: true as const,
  data: { path: defaultPath, isDefault: true },
}))
const checkDataSource = vi.fn(async () => ({
  ok: true as const,
  data: { status: 'found' as const },
}))
const pickDataSource = vi.fn(async () => ({ ok: true as const, data: { path: pickedPath } }))
const setDataSource = vi.fn(async () => ({ ok: true as const, data: { path: pickedPath } }))
const activateSampleDesk = vi.fn(async () => ({
  ok: true as const,
  data: { path: 'C:/app/sample-desk', active: true },
}))
const clearSampleDesk = vi.fn(async () => ({ ok: true as const, data: { cleared: true } }))
const setSecret = vi.fn(async () => ({ ok: true as const, data: { name: 'ai-provider-key' } }))
const setSetting = vi.fn(async () => ({
  ok: true as const,
  data: { key: 'llm_base', kind: 'text' as const, value: '' },
}))
const completeArrival = vi.fn<() => Promise<ArrivalCompleteResult>>(async () => ({
  ok: true,
  data: { completed: true },
}))
const getMailState = vi.fn(async () => ({
  ok: true as const,
  data: {
    status: {
      state: 'unconfigured',
      folder: null,
      checkedAt: null,
      messages: 0,
      unparsed: 0,
      filed: 0,
      lastError: '',
    },
    templateUrl: '',
    importUrl: '',
    signInUrl: '',
    selfAddress: '',
    observedOutbound: false,
  },
}))
const getCalendar = vi.fn(async () => ({
  ok: true as const,
  data: { connected: false, path: null, events: [], generatedAt: null, sourceKind: null },
}))

const settings: SettingEntry[] = [
  { key: 'endpoint_enabled', kind: 'boolean', value: true },
  { key: 'llm_base', kind: 'text', value: 'https://api.example/v1' },
  { key: 'llm_model', kind: 'text', value: 'example-model' },
  { key: 'llm_key', kind: 'secret', value: '', hasValue: false },
]
const listSettings = vi.fn(async () => ({ ok: true as const, data: settings }))
const getLocalProfile = vi.fn(async () => ({
  ok: true as const,
  data: { name: '', backgroundAi: false },
}))
const saveLocalProfile = vi.fn(async (data: { name: string; backgroundAi: boolean }) => ({
  ok: true as const,
  data,
}))

beforeEach(() => {
  for (const mock of [
    getDataSource,
    checkDataSource,
    pickDataSource,
    setDataSource,
    activateSampleDesk,
    clearSampleDesk,
    setSecret,
    setSetting,
    completeArrival,
    listSettings,
    getMailState,
    getCalendar,
    getLocalProfile,
    saveLocalProfile,
  ]) {
    mock.mockClear()
  }
  getDataSource.mockResolvedValue({ ok: true, data: { path: defaultPath, isDefault: true } })
  checkDataSource.mockResolvedValue({ ok: true, data: { status: 'found' } })
  pickDataSource.mockResolvedValue({ ok: true, data: { path: pickedPath } })
  setDataSource.mockResolvedValue({ ok: true, data: { path: pickedPath } })
  activateSampleDesk.mockResolvedValue({
    ok: true,
    data: { path: 'C:/app/sample-desk', active: true },
  })
  clearSampleDesk.mockResolvedValue({ ok: true, data: { cleared: true } })
  setSecret.mockResolvedValue({ ok: true, data: { name: 'ai-provider-key' } })
  setSetting.mockResolvedValue({
    ok: true,
    data: { key: 'llm_base', kind: 'text', value: '' },
  })
  completeArrival.mockResolvedValue({ ok: true, data: { completed: true } })
  listSettings.mockResolvedValue({ ok: true, data: settings })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      getDataSource,
      checkDataSource,
      pickDataSource,
      setDataSource,
      activateSampleDesk,
      clearSampleDesk,
      setSecret,
      setSetting,
      completeArrival,
      listSettings,
      getMailState,
      getCalendar,
      getLocalProfile,
      saveLocalProfile,
    },
  })
})

const renderModal = () => {
  const onComplete = vi.fn()
  const onClose = vi.fn()
  render(<OnboardingModal onComplete={onComplete} onClose={onClose} />)
  return onComplete
}

const openDataStep = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Continue on this device' }))
  await screen.findByRole('heading', { name: 'Bring in your sources' })
  await screen.findByText(defaultPath)
}

describe('OnboardingModal', () => {
  it('opens on the local profile and stores an optional device-only label before showing the workbook', async () => {
    renderModal()

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByRole('heading', { level: 1, name: 'Set up your desk' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Your local desk' })).toBeInTheDocument()
    fireEvent.change(await screen.findByLabelText('Desk name'), {
      target: { value: 'Fixture desk' },
    })
    await openDataStep()
    expect(saveLocalProfile).toHaveBeenCalledWith({ name: 'Fixture desk', backgroundAi: false })
    expect(await screen.findByText(defaultPath)).toBeInTheDocument()
    expect(await screen.findByText('Workbook found.')).toBeInTheDocument()
    expect(screen.queryByText(/progress/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /sign in/i })).not.toBeInTheDocument()
    expect(screen.getByText(/No cloud account/)).toBeInTheDocument()
  })

  it('uses the sample desk only when it is chosen, then moves on', async () => {
    renderModal()
    await openDataStep()

    expect(activateSampleDesk).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Use the sample desk' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(activateSampleDesk).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('heading', { name: 'Your AI connection' })).toBeInTheDocument()
    expect(screen.getByText(/Sample desk ready/)).toBeInTheDocument()
  })

  it('keeps the sample choice when Back returns to the data step', async () => {
    renderModal()
    await openDataStep()

    fireEvent.click(screen.getByRole('button', { name: 'Use the sample desk' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('heading', { name: 'Your AI connection' })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(screen.getByRole('button', { name: 'Use the sample desk' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('clears samples in one action when a real folder is chosen', async () => {
    renderModal()
    await openDataStep()

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))
    await screen.findByText(pickedPath)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(setDataSource).toHaveBeenCalledWith(pickedPath))
    expect(clearSampleDesk).toHaveBeenCalledTimes(1)
    expect(
      await screen.findByText('Samples cleared. Reading D:/work/pipeline.'),
    ).toBeInTheDocument()
  })

  it('saves the optional key and finishes with the connection', async () => {
    const onComplete = renderModal()
    await openDataStep()

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    const key = await screen.findByLabelText('AI key')
    fireEvent.change(key, { target: { value: 'sk-test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open my desk' }))

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))
    expect(setSecret).toHaveBeenCalledWith('ai-provider-key', 'sk-test')
    expect(completeArrival).toHaveBeenCalledWith()
  })

  it('finishes honestly when the connection is left for later', async () => {
    const onComplete = renderModal()
    await openDataStep()

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Set up later' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open my desk' }))

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))
    expect(completeArrival).toHaveBeenCalledWith()
  })

  it('dismisses from any step and persists the skip', async () => {
    const onComplete = renderModal()

    fireEvent.click(await screen.findByRole('button', { name: 'Skip for now' }))

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))
    expect(completeArrival).toHaveBeenCalledWith()
  })

  it('treats Escape as a close, not a permanent skip', async () => {
    renderModal()

    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(completeArrival).not.toHaveBeenCalled()
  })

  it('wraps Tab forward and Shift+Tab backward over the visible step only', async () => {
    renderModal()
    const dialog = await screen.findByRole('dialog')
    const focusables = [
      ...dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((element) => element.closest('[hidden]') === null)
    const first = focusables[0] as HTMLElement
    const last = focusables.at(-1) as HTMLElement

    last.focus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(document.activeElement).toBe(first)

    first.focus()
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('moves focus into the next step instead of dropping it on the body', async () => {
    renderModal()
    await openDataStep()

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    const panel = await screen.findByRole('heading', { name: 'Your AI connection' })
    await waitFor(() =>
      expect(panel.closest('[data-onboarding-step]')?.contains(document.activeElement)).toBe(true),
    )
  })

  it('keeps the three source choices visible without wiring anything on source-step skip', async () => {
    const done = renderModal()
    await openDataStep()
    expect(screen.getByRole('list', { name: 'Sources you can use' })).toHaveTextContent(
      /Workbook.*Calendar.*Mail/,
    )
    expect(
      screen.getByRole('list', { name: 'Setup progress' }).querySelector('[aria-current="step"]'),
    ).toHaveTextContent('Sources')
    expect(screen.getByRole('button', { name: 'Choose folder' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Use the sample desk' }))
    expect(activateSampleDesk).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Set up later' }))
    await waitFor(() => expect(done).toHaveBeenCalledOnce())
    expect(activateSampleDesk).not.toHaveBeenCalled()
    expect(setDataSource).not.toHaveBeenCalled()
    expect(setSecret).not.toHaveBeenCalled()
  })

  it('keeps the modal open and names the failure when completion cannot be stored', async () => {
    completeArrival.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'Arrival state is unavailable.' },
    })
    const onComplete = renderModal()

    fireEvent.click(await screen.findByRole('button', { name: 'Skip for now' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Arrival state is unavailable.')
    expect(onComplete).not.toHaveBeenCalled()
  })
})
