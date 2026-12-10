import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  SecretSetResult,
  SettingEntry,
  SettingsListResult,
  SettingsSetResult,
} from '../../shared/ipc-contract'
import { ConnectionStep } from './onboarding-connection-step'

const settings: SettingEntry[] = [
  { key: 'endpoint_enabled', kind: 'boolean', value: true },
  { key: 'llm_base', kind: 'text', value: 'https://api.example/v1' },
  { key: 'llm_model', kind: 'text', value: 'example-model' },
  { key: 'llm_key', kind: 'secret', value: '', hasValue: false },
]

const listSettings = vi.fn<() => Promise<SettingsListResult>>(async () => ({
  ok: true,
  data: settings,
}))
const setSetting = vi.fn<() => Promise<SettingsSetResult>>(async () => ({
  ok: true,
  data: { key: 'llm_base', kind: 'text', value: 'https://next.example/v1' },
}))
const setSecret = vi.fn<() => Promise<SecretSetResult>>(async () => ({
  ok: true,
  data: { name: 'ai-provider-key' },
}))

beforeEach(() => {
  listSettings.mockReset()
  listSettings.mockResolvedValue({ ok: true, data: settings })
  setSetting.mockReset()
  setSetting.mockResolvedValue({
    ok: true,
    data: { key: 'llm_base', kind: 'text', value: 'https://next.example/v1' },
  })
  setSecret.mockReset()
  setSecret.mockResolvedValue({ ok: true, data: { name: 'ai-provider-key' } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { listSettings, setSetting, setSecret },
  })
})

const renderStep = () => {
  const onContinue = vi.fn()
  const onBack = vi.fn()
  render(<ConnectionStep onContinue={onContinue} onBack={onBack} />)
  return { onContinue, onBack }
}

describe('ConnectionStep', () => {
  it('shows the saved endpoint and saves a changed base URL in one action', async () => {
    renderStep()

    const base = await screen.findByRole('textbox', { name: 'Base URL' })
    expect(base).toHaveValue('https://api.example/v1')
    expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('example-model')

    fireEvent.change(base, { target: { value: 'https://next.example/v1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    await waitFor(() =>
      expect(setSetting).toHaveBeenCalledWith({
        key: 'llm_base',
        value: 'https://next.example/v1',
      }),
    )
    expect(await screen.findByText('AI endpoint saved.')).toBeInTheDocument()
  })

  it('names a refused endpoint save beside the field', async () => {
    setSetting.mockResolvedValue({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'Enter an http(s) URL.' },
    })
    renderStep()

    fireEvent.change(await screen.findByRole('textbox', { name: 'Base URL' }), {
      target: { value: 'not a url' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter an http(s) URL.')
  })

  it('retries a failed settings read', async () => {
    listSettings
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'INTERNAL', message: 'The settings store is unavailable.' },
      })
      .mockResolvedValueOnce({ ok: true, data: settings })
    renderStep()

    expect(await screen.findByRole('alert')).toHaveTextContent('The settings store is unavailable.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('textbox', { name: 'Base URL' })).toBeInTheDocument()
    expect(listSettings).toHaveBeenCalledTimes(2)
  })

  it('saves the key on Continue', async () => {
    const { onContinue } = renderStep()

    fireEvent.change(await screen.findByLabelText('AI key'), { target: { value: 'sk-here' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(onContinue).toHaveBeenCalledWith())
    expect(setSecret).toHaveBeenCalledWith('ai-provider-key', 'sk-here')
  })

  it('leaves the connection for later without saving a typed key', async () => {
    const { onContinue } = renderStep()

    fireEvent.change(await screen.findByLabelText('AI key'), { target: { value: 'sk-later' } })
    fireEvent.click(screen.getByRole('button', { name: 'Set up later' }))

    expect(onContinue).toHaveBeenCalledWith()
    expect(setSecret).not.toHaveBeenCalled()
  })

  it('keeps the step open when the key cannot be stored', async () => {
    setSecret.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'Secret storage is unavailable on this machine.' },
    })
    const { onContinue } = renderStep()

    fireEvent.change(await screen.findByLabelText('AI key'), { target: { value: 'sk-here' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Secret storage is unavailable on this machine.',
    )
    expect(onContinue).not.toHaveBeenCalled()
  })
})
